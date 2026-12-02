import * as cdk from 'aws-cdk-lib/core';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct, IConstruct } from 'constructs';
import { AppConfig } from './config';

export interface FrontendStackProps extends cdk.StackProps {
  config: AppConfig;
  bucket: s3.IBucket;
  table: dynamodb.ITableV2;
  splitQueue: sqs.IQueue;
  repository: ecr.IRepository;
  vpc: ec2.IVpc;
  cluster: ecs.ICluster;
  securityGroup: ec2.ISecurityGroup;
}

export class FrontendStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: FrontendStackProps) {
    super(scope, id, props);
    const config = props.config;

    cdk.Aspects.of(this).add({
      visit(node: IConstruct) {
        if (node instanceof cdk.CfnResource) {
          node.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);
        }
      },
    });

    const task = new ecs.FargateTaskDefinition(this, 'FrontendTask', {
      family: config.frontendTaskFamily,
      cpu: 512,
      memoryLimitMiB: 1024,
    });

    if (config.frontendImageUri) {
      props.repository.grantPull(task.obtainExecutionRole());
    }
    const container = task.addContainer(config.frontendContainerName, {
      image: config.frontendImageUri
        ? ecs.ContainerImage.fromRegistry(config.frontendImageUri)
        : ecs.ContainerImage.fromEcrRepository(props.repository, config.frontendImageTag),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'frontend' }),
      environment: {
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: config.frontendContainerPort.toString(),
        AWS_REGION: this.region,
        DYNAMODB_TABLE_NAME: props.table.tableName,
        AWS_S3_BUCKET: props.bucket.bucketName,
        SQS_PDF_SPLIT_QUEUE_URL: props.splitQueue.queueUrl,
      },
    });
    container.addPortMappings({
      containerPort: config.frontendContainerPort,
      protocol: ecs.Protocol.TCP,
    });

    props.bucket.grantReadWrite(task.taskRole);
    props.table.grantReadWriteData(task.taskRole);
    props.splitQueue.grantSendMessages(task.taskRole);

    new ecs.FargateService(this, 'FrontendService', {
      serviceName: config.frontendServiceName,
      cluster: props.cluster,
      taskDefinition: task,
      desiredCount: config.frontendDesiredCount,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { enable: true, rollback: false },
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [props.securityGroup],
    });
  }
}
