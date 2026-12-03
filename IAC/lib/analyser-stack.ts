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

export interface AnalyserStackProps extends cdk.StackProps {
  config: AppConfig;
  bucket: s3.IBucket;
  table: dynamodb.ITableV2;
  splitQueue: sqs.IQueue;
  conversionQueue: sqs.IQueue;
  repository: ecr.IRepository;
  vpc: ec2.IVpc;
  cluster: ecs.ICluster;
  securityGroup: ec2.ISecurityGroup;
}

export class AnalyserStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: AnalyserStackProps) {
    super(scope, id, props);
    const config = props.config;

    cdk.Aspects.of(this).add({
      visit(node: IConstruct) {
        if (node instanceof cdk.CfnResource) {
          node.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);
        }
      },
    });

    const task = new ecs.FargateTaskDefinition(this, 'AnalyserTask', {
      family: config.analyserTaskFamily,
      cpu: 2048,
      memoryLimitMiB: 4096,
    });

    if (config.analyserImageUri) {
      props.repository.grantPull(task.obtainExecutionRole());
    }
    task.addContainer(config.analyserContainerName, {
      image: config.analyserImageUri
        ? ecs.ContainerImage.fromRegistry(config.analyserImageUri)
        : ecs.ContainerImage.fromEcrRepository(props.repository, config.analyserImageTag),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'analyser' }),
      environment: {
        AWS_REGION: this.region,
        DDB_TABLE_NAME: props.table.tableName,
        ANTHROPIC_BEDROCK_MODEL_ID: config.bedrockModelId,
        CLAUDE_CODE_USE_BEDROCK: '1',
        PROJECT_ROOT: '/app',
        SQS_PDF_SPLIT_QUEUE_URL: props.splitQueue.queueUrl,
        SQS_PAGE_CONVERSION_QUEUE_URL: props.conversionQueue.queueUrl,
      },
    });

    props.bucket.grantReadWrite(task.taskRole);
    props.table.grantReadWriteData(task.taskRole);
    props.splitQueue.grantConsumeMessages(task.taskRole);
    props.conversionQueue.grantSendMessages(task.taskRole);
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      resources: ['*'],
    }));

    // The circuit breaker reports a failed rollout without automatically restoring
    // the previous task definition, making the failed image visible for diagnosis.
    new ecs.FargateService(this, 'AnalyserService', {
      serviceName: config.analyserServiceName,
      cluster: props.cluster,
      taskDefinition: task,
      desiredCount: config.analyserDesiredCount,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: false },
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [props.securityGroup],
    });
  }
}
