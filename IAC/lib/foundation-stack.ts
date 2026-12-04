import * as cdk from 'aws-cdk-lib/core';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct, IConstruct } from 'constructs';
import { AppConfig } from './config';

export interface FoundationStackProps extends cdk.StackProps {
  config: AppConfig;
}

export class FoundationStack extends cdk.Stack {
  public readonly bucket: s3.Bucket;
  public readonly splitQueue: sqs.Queue;
  public readonly conversionQueue: sqs.Queue;
  public readonly table: dynamodb.TableV2;
  public readonly analyserRepository: ecr.Repository;
  public readonly converterRepository: ecr.Repository;
  public readonly frontendRepository: ecr.Repository;
  public readonly vpc: ec2.IVpc;
  public readonly cluster: ecs.Cluster;
  public readonly securityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: FoundationStackProps) {
    super(scope, id, props);

    // Recreate disposable infrastructure after stack removal, but retain data stores.
    cdk.Aspects.of(this).add({
      visit(node: IConstruct) {
        if (
          node instanceof cdk.CfnResource
          && node.cfnResourceType !== 'AWS::S3::Bucket'
          && node.cfnResourceType !== 'AWS::DynamoDB::GlobalTable'
        ) {
          node.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);
        }
      },
    });

    const config = props.config;
    this.bucket = new s3.Bucket(this, 'IacBucket', {
      bucketNamePrefix: config.bucketPrefix,
      bucketNamespace: s3.BucketNamespace.ACCOUNT_REGIONAL,
      versioned: false,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    this.splitQueue = new sqs.Queue(this, 'SplitQueue', {
      queueName: config.splitQueueName,
      visibilityTimeout: cdk.Duration.seconds(7200),
    });
    this.conversionQueue = new sqs.Queue(this, 'ConversionQueue', {
      queueName: config.conversionQueueName,
      visibilityTimeout: cdk.Duration.seconds(7200),
    });
    this.table = new dynamodb.TableV2(this, 'Table', {
      tableName: config.tableName,
      partitionKey: { name: 'user_id', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'type', type: dynamodb.AttributeType.STRING },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // Independent repositories let each service retain its own release history.
    this.analyserRepository = new ecr.Repository(this, 'AnalyserRepository', {
      repositoryName: config.analyserRepositoryName,
      imageScanOnPush: true,
    });
    this.converterRepository = new ecr.Repository(this, 'ConverterRepository', {
      repositoryName: config.converterRepositoryName,
      imageScanOnPush: true,
    });
    this.frontendRepository = new ecr.Repository(this, 'FrontendRepository', {
      repositoryName: config.frontendRepositoryName,
      imageScanOnPush: true,
    });
    for (const repository of [
      this.analyserRepository,
      this.converterRepository,
      this.frontendRepository,
    ]) {
      repository.addLifecycleRule({
        rulePriority: 1,
        tagPrefixList: ['sha-'],
        maxImageCount: 5,
      });
      repository.addLifecycleRule({
        rulePriority: 2,
        tagStatus: ecr.TagStatus.UNTAGGED,
        maxImageCount: 1,
      });
    }

    this.vpc = ec2.Vpc.fromLookup(this, 'DefaultVpc', { isDefault: true });
    this.cluster = new ecs.Cluster(this, 'Cluster', {
      clusterName: config.clusterName,
      vpc: this.vpc,
    });
    this.securityGroup = new ec2.SecurityGroup(this, 'WorkersSecurityGroup', {
      vpc: this.vpc,
    });

    new cdk.CfnOutput(this, 'BucketName', { value: this.bucket.bucketName });
    new cdk.CfnOutput(this, 'TableName', { value: this.table.tableName });
    new cdk.CfnOutput(this, 'SplitQueueUrl', { value: this.splitQueue.queueUrl });
    new cdk.CfnOutput(this, 'ConversionQueueUrl', { value: this.conversionQueue.queueUrl });
    new cdk.CfnOutput(this, 'AnalyserRepositoryUri', {
      value: this.analyserRepository.repositoryUri,
    });
    new cdk.CfnOutput(this, 'ConverterRepositoryUri', {
      value: this.converterRepository.repositoryUri,
    });
    new cdk.CfnOutput(this, 'FrontendRepositoryUri', {
      value: this.frontendRepository.repositoryUri,
    });
    new cdk.CfnOutput(this, 'ClusterName', { value: this.cluster.clusterName });
  }
}
