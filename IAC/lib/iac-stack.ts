import * as cdk from 'aws-cdk-lib/core';
import { AppConfig } from './config';
import { ConverterStack } from './converter-stack';
import { FoundationStack } from './foundation-stack';
import { FrontendStack } from './frontend-stack';
import { SplitterStack } from './splitter-stack';

export interface IacStacks {
  foundation: FoundationStack;
  splitter: SplitterStack;
  converter: ConverterStack;
  frontend: FrontendStack;
}

export function createIacStacks(
  app: cdk.App,
  config: AppConfig,
  env: cdk.Environment,
): IacStacks {
  const foundation = new FoundationStack(app, `${config.stackName}-foundation`, {
    config,
    env,
  });
  const common = { config, env };

  const splitter = new SplitterStack(app, `${config.stackName}-splitter`, {
    ...common,
    bucket: foundation.bucket,
    table: foundation.table,
    splitQueue: foundation.splitQueue,
    conversionQueue: foundation.conversionQueue,
    repository: foundation.splitterRepository,
    vpc: foundation.vpc,
    cluster: foundation.cluster,
    securityGroup: foundation.securityGroup,
  });
  const converter = new ConverterStack(app, `${config.stackName}-converter`, {
    ...common,
    bucket: foundation.bucket,
    table: foundation.table,
    conversionQueue: foundation.conversionQueue,
    repository: foundation.converterRepository,
    vpc: foundation.vpc,
    cluster: foundation.cluster,
    securityGroup: foundation.securityGroup,
  });
  const frontend = new FrontendStack(app, `${config.stackName}-frontend`, {
    ...common,
    bucket: foundation.bucket,
    table: foundation.table,
    splitQueue: foundation.splitQueue,
    repository: foundation.frontendRepository,
    vpc: foundation.vpc,
    cluster: foundation.cluster,
    securityGroup: foundation.securityGroup,
  });

  // CDK receives these dependencies from imported construct references and
  // generates cross-stack CloudFormation exports/imports automatically.
  return { foundation, splitter, converter, frontend };
}
