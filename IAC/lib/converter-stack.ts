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

export interface ConverterStackProps extends cdk.StackProps {
  config: AppConfig;
  bucket: s3.IBucket;
  table: dynamodb.ITableV2;
  conversionQueue: sqs.IQueue;
  repository: ecr.IRepository;
  vpc: ec2.IVpc;
  cluster: ecs.ICluster;
  securityGroup: ec2.ISecurityGroup;
}

export class ConverterStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ConverterStackProps) {
    super(scope, id, props);
    const config = props.config;

    cdk.Aspects.of(this).add({
      visit(node: IConstruct) {
        if (node instanceof cdk.CfnResource) {
          node.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);
        }
      },
    });

    const task = new ecs.FargateTaskDefinition(this, 'ConverterTask', {
      family: config.converterTaskFamily,
      cpu: 2048,
      memoryLimitMiB: 8192,
      ephemeralStorageGiB: 40,
    });

    if (config.converterImageUri) {
      props.repository.grantPull(task.obtainExecutionRole());
    }
    task.addContainer(config.converterContainerName, {
      image: config.converterImageUri
        ? ecs.ContainerImage.fromRegistry(config.converterImageUri)
        : ecs.ContainerImage.fromEcrRepository(props.repository, config.converterImageTag),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'converter' }),
      environment: {
        AWS_REGION: this.region,
        DDB_TABLE_NAME: props.table.tableName,
        ANTHROPIC_BEDROCK_MODEL_ID: config.bedrockModelId,
        CLAUDE_CODE_USE_BEDROCK: '1',
        PROJECT_ROOT: '/app',
        S3_BUCKET: props.bucket.bucketName,
        SQS_QUEUE_URL: props.conversionQueue.queueUrl,
        SQS_VISIBILITY_TIMEOUT: '7200',
      },
    });

    props.bucket.grantReadWrite(task.taskRole);
    props.table.grantReadWriteData(task.taskRole);
    props.conversionQueue.grantConsumeMessages(task.taskRole);
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      resources: ['*'],
    }));

    new ecs.FargateService(this, 'ConverterService', {
      serviceName: config.converterServiceName,
      cluster: props.cluster,
      taskDefinition: task,
      desiredCount: config.converterDesiredCount,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: false },
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [props.securityGroup],
    });
  }
}
