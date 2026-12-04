import * as cdk from 'aws-cdk-lib/core';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AppConfig } from '../lib/config';
import { createIacStacks } from '../lib/iac-stack';

const config: AppConfig = {
  stackName: 'TestStack',
  region: 'us-west-2',
  bucketPrefix: 'test-pdf-worker',
  splitQueueName: 'test-split',
  conversionQueueName: 'test-conversion',
  tableName: 'test-table',
  analyserRepositoryName: 'test-analyser-repository',
  converterRepositoryName: 'test-converter-repository',
  frontendRepositoryName: 'test-frontend-repository',
  clusterName: 'test-cluster',
  analyserTaskFamily: 'test-analyser',
  converterTaskFamily: 'test-converter',
  frontendTaskFamily: 'test-frontend',
  analyserContainerName: 'analyser',
  converterContainerName: 'converter',
  frontendContainerName: 'frontend',
  analyserServiceName: 'test-analyser',
  converterServiceName: 'test-converter',
  frontendServiceName: 'test-frontend',
  analyserImageTag: 'analyser',
  converterImageTag: 'converter',
  frontendImageTag: 'frontend',
  analyserDesiredCount: 0,
  converterDesiredCount: 0,
  frontendDesiredCount: 0,
  frontendContainerPort: 3000,
  bedrockModelId: 'test-model',
};

function synthesize(overrides: Partial<AppConfig> = {}) {
  const app = new cdk.App();
  const stacks = createIacStacks(app, { ...config, ...overrides }, {
    account: '111111111111',
    region: config.region,
  });
  return {
    foundation: Template.fromStack(stacks.foundation),
    analyser: Template.fromStack(stacks.analyser),
    converter: Template.fromStack(stacks.converter),
    frontend: Template.fromStack(stacks.frontend),
  };
}

test('creates shared resources in the foundation stack', () => {
  const { foundation } = synthesize();
  foundation.resourceCountIs('AWS::S3::Bucket', 1);
  foundation.resourceCountIs('AWS::SQS::Queue', 2);
  foundation.resourceCountIs('AWS::DynamoDB::GlobalTable', 1);
  foundation.resourceCountIs('AWS::ECR::Repository', 3);
  foundation.resourceCountIs('AWS::ECS::Cluster', 1);
  foundation.resourceCountIs('AWS::ECS::TaskDefinition', 0);
  foundation.resourceCountIs('AWS::ECS::Service', 0);
  const repositories = foundation.findResources('AWS::ECR::Repository');
  for (const repository of Object.values(repositories)) {
    const properties = repository.Properties as {
      LifecyclePolicy: { LifecyclePolicyText: string };
    };
    const policy = JSON.parse(properties.LifecyclePolicy.LifecyclePolicyText) as {
      rules: Array<{
        rulePriority: number;
        selection: Record<string, unknown>;
        action: { type: string };
      }>;
    };
    expect(policy.rules).toEqual(expect.arrayContaining([
      expect.objectContaining({
        rulePriority: 1,
        selection: expect.objectContaining({
          tagStatus: 'tagged',
          tagPrefixList: ['sha-'],
          countType: 'imageCountMoreThan',
          countNumber: 5,
        }),
        action: { type: 'expire' },
      }),
      expect.objectContaining({
        rulePriority: 2,
        selection: expect.objectContaining({
          tagStatus: 'untagged',
          countType: 'imageCountMoreThan',
          countNumber: 1,
        }),
        action: { type: 'expire' },
      }),
    ]));
  }
  foundation.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
    KeySchema: [
      { AttributeName: 'user_id', KeyType: 'HASH' },
      { AttributeName: 'type', KeyType: 'RANGE' },
    ],
  });
});

test('creates one independently deployable service in each application stack', () => {
  const stacks = synthesize();
  for (const template of [stacks.analyser, stacks.converter, stacks.frontend]) {
    template.resourceCountIs('AWS::ECS::TaskDefinition', 1);
    template.resourceCountIs('AWS::ECS::Service', 1);
    template.hasResourceProperties('AWS::ECS::Service', {
      DesiredCount: 0,
      DeploymentConfiguration: {
        MaximumPercent: 200,
        MinimumHealthyPercent: 100,
        DeploymentCircuitBreaker: {
          Enable: true,
          Rollback: false,
        },
      },
    });
  }
});

test('uses an immutable digest when a deployment supplies an image URI', () => {
  const frontendImageUri =
    `111111111111.dkr.ecr.us-west-2.amazonaws.com/test-frontend-repository@sha256:${'a'.repeat(64)}`;
  const { frontend } = synthesize({ frontendImageUri });

  frontend.hasResourceProperties('AWS::ECS::TaskDefinition', {
    ContainerDefinitions: Match.arrayWith([
      Match.objectLike({
        Name: 'frontend',
        Image: frontendImageUri,
      }),
    ]),
  });
});

test('retains S3 and DynamoDB while deleting replaceable infrastructure', () => {
  const stacks = synthesize();
  const foundation = stacks.foundation.toJSON().Resources as Record<string, {
    Type: string;
    DeletionPolicy?: string;
    UpdateReplacePolicy?: string;
  }>;

  for (const resource of Object.values(foundation)) {
    if (resource.Type === 'AWS::S3::Bucket' || resource.Type === 'AWS::DynamoDB::GlobalTable') {
      expect(resource.DeletionPolicy).toBe('Retain');
      expect(resource.UpdateReplacePolicy).toBe('Retain');
      continue;
    }
    expect(resource.DeletionPolicy).toBe('Delete');
    expect(resource.UpdateReplacePolicy).toBe('Delete');
  }

  for (const template of Object.values(stacks)) {
    if (template === stacks.foundation) {
      continue;
    }
    const resources = template.toJSON().Resources as Record<string, {
      DeletionPolicy?: string;
      UpdateReplacePolicy?: string;
    }>;
    expect(Object.keys(resources).length).toBeGreaterThan(0);
    for (const resource of Object.values(resources)) {
      expect(resource.DeletionPolicy).toBe('Delete');
      expect(resource.UpdateReplacePolicy).toBe('Delete');
    }
  }
});
