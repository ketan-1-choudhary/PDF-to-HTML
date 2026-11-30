import * as cdk from 'aws-cdk-lib/core';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct, IConstruct } from 'constructs';
import { AppConfig } from './config';

export interface IacStackProps extends cdk.StackProps {
  config: AppConfig;
}

export class IacStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: IacStackProps) {
    super(scope, id, props);

    // Every CloudFormation resource in this stack is deleted when the stack is removed.
    // This includes data stores and image repositories, so deletion is intentionally destructive.
    cdk.Aspects.of(this).add({
      visit(node: IConstruct) {
        if (node instanceof cdk.CfnResource) {
          node.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);
        }
      },
    });

    const config = props.config;

    // CDK creates the application resources and passes their generated names and URLs
    // to the containers below; these values do not need GitHub configuration.
    const bucket = new s3.Bucket(this, 'IacBucket', {
      bucketNamePrefix: config.bucketPrefix,
      bucketNamespace: s3.BucketNamespace.ACCOUNT_REGIONAL,
      versioned: false,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
    });

    const splitQueue = new sqs.Queue(this, 'SplitQueue', {
      queueName: config.splitQueueName,
      visibilityTimeout: cdk.Duration.seconds(7200),
    });
    const conversionQueue = new sqs.Queue(this, 'ConversionQueue', {
      queueName: config.conversionQueueName,
      visibilityTimeout: cdk.Duration.seconds(7200),
    });
    const table = new dynamodb.TableV2(this, 'Table', {
      tableName: config.tableName,
      partitionKey: { name: 'user_id', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'type', type: dynamodb.AttributeType.STRING },
    });

    // Each application has an independent repository so its images can be built,
    // retained, and deployed without affecting the other applications.
    const splitterRepository = new ecr.Repository(this, 'Repository', {
      repositoryName: config.splitterRepositoryName,
      imageScanOnPush: true,
    });
    const converterRepository = new ecr.Repository(this, 'ConverterRepository', {
      repositoryName: config.converterRepositoryName,
      imageScanOnPush: true,
    });
    const frontendRepository = new ecr.Repository(this, 'FrontendRepository', {
      repositoryName: config.frontendRepositoryName,
      imageScanOnPush: true,
    });
    for (const repository of [
      splitterRepository,
      converterRepository,
      frontendRepository,
    ]) {
      // Keep the five newest commit images as deployment and rollback history.
      repository.addLifecycleRule({
        rulePriority: 1,
        tagPrefixList: ['sha-'],
        maxImageCount: 5,
      });
      // Do not retain images that lost or never received a deployment tag.
      repository.addLifecycleRule({
        rulePriority: 2,
        tagStatus: ecr.TagStatus.UNTAGGED,
        maxImageCount: 1,
      });
    }

    // Reuse the account's default VPC and create one shared ECS cluster and security group.
    const vpc = ec2.Vpc.fromLookup(this, 'DefaultVpc', { isDefault: true });
    const cluster = new ecs.Cluster(this, 'Cluster', {
      clusterName: config.clusterName,
      vpc,
    });
    const securityGroup = new ec2.SecurityGroup(this, 'WorkersSecurityGroup', { vpc });

    // A task definition is the ECS launch template: CPU, memory, image, environment,
    // IAM role, logging, and network-facing port configuration all belong here.
    const splitterTask = new ecs.FargateTaskDefinition(this, 'SplitterTask', {
      family: config.splitterTaskFamily,
      cpu: 2048,
      memoryLimitMiB: 4096,
    });
    const converterTask = new ecs.FargateTaskDefinition(this, 'ConverterTask', {
      family: config.converterTaskFamily,
      cpu: 2048,
      memoryLimitMiB: 8192,
      ephemeralStorageGiB: 40,
    });
    const frontendTask = new ecs.FargateTaskDefinition(this, 'FrontendTask', {
      family: config.frontendTaskFamily,
      cpu: 512,
      memoryLimitMiB: 1024,
    });

    const commonEnvironment = {
      AWS_REGION: this.region,
      DDB_TABLE_NAME: table.tableName,
      ANTHROPIC_BEDROCK_MODEL_ID: config.bedrockModelId,
      CLAUDE_CODE_USE_BEDROCK: '1',
      PROJECT_ROOT: '/app',
    };

    // fromRegistry() is needed when CI supplies an immutable ECR digest. Granting
    // pull on the task execution role permits ECS itself to fetch that digest.
    if (config.splitterImageUri) {
      splitterRepository.grantPull(splitterTask.obtainExecutionRole());
    }
    if (config.converterImageUri) {
      converterRepository.grantPull(converterTask.obtainExecutionRole());
    }
    if (config.frontendImageUri) {
      frontendRepository.grantPull(frontendTask.obtainExecutionRole());
    }

    // CI supplies sha256 image URIs. Local CDK runs fall back to the configured tags.
    splitterTask.addContainer(config.splitterContainerName, {
      image: config.splitterImageUri
        ? ecs.ContainerImage.fromRegistry(config.splitterImageUri)
        : ecs.ContainerImage.fromEcrRepository(splitterRepository, config.splitterImageTag),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'splitter' }),
      environment: {
        ...commonEnvironment,
        SQS_PDF_SPLIT_QUEUE_URL: splitQueue.queueUrl,
        SQS_PAGE_CONVERSION_QUEUE_URL: conversionQueue.queueUrl,
      },
    });
    converterTask.addContainer(config.converterContainerName, {
      image: config.converterImageUri
        ? ecs.ContainerImage.fromRegistry(config.converterImageUri)
        : ecs.ContainerImage.fromEcrRepository(converterRepository, config.converterImageTag),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'converter' }),
      environment: {
        ...commonEnvironment,
        S3_BUCKET: bucket.bucketName,
        SQS_QUEUE_URL: conversionQueue.queueUrl,
        SQS_VISIBILITY_TIMEOUT: '7200',
      },
    });
    const frontendContainer = frontendTask.addContainer(config.frontendContainerName, {
      image: config.frontendImageUri
        ? ecs.ContainerImage.fromRegistry(config.frontendImageUri)
        : ecs.ContainerImage.fromEcrRepository(frontendRepository, config.frontendImageTag),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'frontend' }),
      environment: {
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: config.frontendContainerPort.toString(),
        AWS_REGION: this.region,
        DYNAMODB_TABLE_NAME: table.tableName,
        AWS_S3_BUCKET: bucket.bucketName,
        SQS_PDF_SPLIT_QUEUE_URL: splitQueue.queueUrl,
      },
    });
    frontendContainer.addPortMappings({
      containerPort: config.frontendContainerPort,
      protocol: ecs.Protocol.TCP,
    });

    // Task roles authorize code running inside the containers. ECS task execution
    // roles above are separate and only handle operational actions such as image pulls.
    bucket.grantReadWrite(splitterTask.taskRole);
    bucket.grantReadWrite(converterTask.taskRole);
    table.grantReadWriteData(splitterTask.taskRole);
    table.grantReadWriteData(converterTask.taskRole);
    splitQueue.grantConsumeMessages(splitterTask.taskRole);
    conversionQueue.grantSendMessages(splitterTask.taskRole);
    conversionQueue.grantConsumeMessages(converterTask.taskRole);
    bucket.grantReadWrite(frontendTask.taskRole);
    table.grantReadWriteData(frontendTask.taskRole);
    splitQueue.grantSendMessages(frontendTask.taskRole);
    for (const task of [splitterTask, converterTask]) {
      task.addToTaskRolePolicy(new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: ['*'],
      }));
    }

    // ECS rolling deployments keep 100% capacity while starting a replacement task.
    // The circuit breaker detects failure, but deliberately leaves the failed
    // deployment visible so it can be investigated instead of silently rolling back.
    new ecs.FargateService(this, 'SplitterService', {
      serviceName: config.splitterServiceName,
      cluster,
      taskDefinition: splitterTask,
      desiredCount: config.splitterDesiredCount,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: false },
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [securityGroup],
    });
    new ecs.FargateService(this, 'ConverterService', {
      serviceName: config.converterServiceName,
      cluster,
      taskDefinition: converterTask,
      desiredCount: config.converterDesiredCount,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: false },
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [securityGroup],
    });
    new ecs.FargateService(this, 'FrontendService', {
      serviceName: config.frontendServiceName,
      cluster,
      taskDefinition: frontendTask,
      desiredCount: config.frontendDesiredCount,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: false },
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [securityGroup],
    });

    // Outputs are useful to local operators and downstream tooling; task images are
    // read directly from ECS by the workflow and do not need an output.
    new cdk.CfnOutput(this, 'BucketName', { value: bucket.bucketName });
    new cdk.CfnOutput(this, 'TableName', { value: table.tableName });
    new cdk.CfnOutput(this, 'SplitQueueUrl', { value: splitQueue.queueUrl });
    new cdk.CfnOutput(this, 'ConversionQueueUrl', { value: conversionQueue.queueUrl });
    new cdk.CfnOutput(this, 'SplitterRepositoryUri', { value: splitterRepository.repositoryUri });
    new cdk.CfnOutput(this, 'ConverterRepositoryUri', { value: converterRepository.repositoryUri });
    new cdk.CfnOutput(this, 'FrontendRepositoryUri', { value: frontendRepository.repositoryUri });
    new cdk.CfnOutput(this, 'ClusterName', { value: cluster.clusterName });
  }
}
