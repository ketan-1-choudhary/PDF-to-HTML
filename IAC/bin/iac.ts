#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { loadConfig } from '../lib/config';
import { createIacStacks } from '../lib/iac-stack';

const config = loadConfig();
const app = new cdk.App();
createIacStacks(app, config, {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: config.region,
});
