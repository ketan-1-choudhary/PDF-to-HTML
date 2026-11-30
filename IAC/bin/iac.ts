#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { loadConfig } from '../lib/config';
import { IacStack } from '../lib/iac-stack';

const config = loadConfig();
const app = new cdk.App();
new IacStack(app, config.stackName, {
  config,
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: config.region },
});
