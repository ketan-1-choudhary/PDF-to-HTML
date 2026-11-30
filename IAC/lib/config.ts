export interface AppConfig {
  stackName: string;
  region: string;
  bucketPrefix: string;
  splitQueueName: string;
  conversionQueueName: string;
  tableName: string;
  splitterRepositoryName: string;
  converterRepositoryName: string;
  frontendRepositoryName: string;
  clusterName: string;
  splitterTaskFamily: string;
  converterTaskFamily: string;
  frontendTaskFamily: string;
  splitterContainerName: string;
  converterContainerName: string;
  frontendContainerName: string;
  splitterServiceName: string;
  converterServiceName: string;
  frontendServiceName: string;
  splitterImageTag: string;
  converterImageTag: string;
  frontendImageTag: string;
  splitterImageUri?: string;
  converterImageUri?: string;
  frontendImageUri?: string;
  splitterDesiredCount: number;
  converterDesiredCount: number;
  frontendDesiredCount: number;
  frontendContainerPort: number;
  bedrockModelId: string;
}

const defaults: Omit<AppConfig, 'splitterImageUri' | 'converterImageUri' | 'frontendImageUri'> = {
  stackName: 'test-pdf-to-html-stack',
  region: 'ap-south-1',
  bucketPrefix: 'test-pdf-to-html-bucket',
  splitQueueName: 'test-split-pdf-jobs',
  conversionQueueName: 'test-convert-pdf-jobs',
  tableName: 'test-pdf-to-html-table',
  splitterRepositoryName: 'test-pdf-splitter-repo',
  converterRepositoryName: 'test-pdf-to-html-repo',
  frontendRepositoryName: 'test-pdf-to-html-frontend-repo',
  clusterName: 'test-pdf-to-html-cluster',
  splitterTaskFamily: 'test-splitter-task',
  converterTaskFamily: 'test-converter-task',
  frontendTaskFamily: 'test-frontend-task',
  splitterContainerName: 'test-splitter-container',
  converterContainerName: 'test-converter-container',
  frontendContainerName: 'test-frontend-container',
  splitterServiceName: 'test-splitter-service',
  converterServiceName: 'test-converter-service',
  frontendServiceName: 'test-frontend-service',
  splitterImageTag: 'splitter',
  converterImageTag: 'con',
  frontendImageTag: 'frontend',
  splitterDesiredCount: 1,
  converterDesiredCount: 1,
  frontendDesiredCount: 0,
  frontendContainerPort: 3000,
  bedrockModelId: 'us.anthropic.claude-opus-5-5',
};

export function loadConfig(): AppConfig {
  const value = (key: string): string | undefined => {
    return process.env[key]?.trim() || undefined;
  };
  const required = (key: string, fallback: string): string => {
    return value(key) || fallback;
  };
  const count = (key: string, fallback: number): number => {
    const configuredValue = value(key);
    if (!configuredValue) {
      return fallback;
    }
    if (!/^(0|[1-9]\d*)$/.test(configuredValue) || !Number.isSafeInteger(Number(configuredValue))) {
      throw new Error(`${key} must be a non-negative integer`);
    }
    return Number(configuredValue);
  };

  const config: AppConfig = {
    stackName: required('STACK_NAME', defaults.stackName),
    region: required('AWS_REGION', defaults.region),
    bucketPrefix: required('S3_BUCKET_PREFIX', defaults.bucketPrefix),
    splitQueueName: required('SPLIT_QUEUE_NAME', defaults.splitQueueName),
    conversionQueueName: required('CONVERSION_QUEUE_NAME', defaults.conversionQueueName),
    tableName: required('DDB_TABLE_NAME', defaults.tableName),
    splitterRepositoryName: required('SPLITTER_ECR_REPOSITORY_NAME', defaults.splitterRepositoryName),
    converterRepositoryName: required('CONVERTER_ECR_REPOSITORY_NAME', defaults.converterRepositoryName),
    frontendRepositoryName: required('FRONTEND_ECR_REPOSITORY_NAME', defaults.frontendRepositoryName),
    clusterName: required('ECS_CLUSTER_NAME', defaults.clusterName),
    splitterTaskFamily: required('SPLITTER_TASK_FAMILY', defaults.splitterTaskFamily),
    converterTaskFamily: required('CONVERTER_TASK_FAMILY', defaults.converterTaskFamily),
    frontendTaskFamily: required('FRONTEND_TASK_FAMILY', defaults.frontendTaskFamily),
    splitterContainerName: required('SPLITTER_CONTAINER_NAME', defaults.splitterContainerName),
    converterContainerName: required('CONVERTER_CONTAINER_NAME', defaults.converterContainerName),
    frontendContainerName: required('FRONTEND_CONTAINER_NAME', defaults.frontendContainerName),
    splitterServiceName: required('SPLITTER_SERVICE_NAME', defaults.splitterServiceName),
    converterServiceName: required('CONVERTER_SERVICE_NAME', defaults.converterServiceName),
    frontendServiceName: required('FRONTEND_SERVICE_NAME', defaults.frontendServiceName),
    splitterImageTag: required('SPLITTER_IMAGE_TAG', defaults.splitterImageTag),
    converterImageTag: required('CONVERTER_IMAGE_TAG', defaults.converterImageTag),
    frontendImageTag: required('FRONTEND_IMAGE_TAG', defaults.frontendImageTag),
    splitterImageUri: value('SPLITTER_IMAGE_URI'),
    converterImageUri: value('CONVERTER_IMAGE_URI'),
    frontendImageUri: value('FRONTEND_IMAGE_URI'),
    splitterDesiredCount: count('SPLITTER_DESIRED_COUNT', defaults.splitterDesiredCount),
    converterDesiredCount: count('CONVERTER_DESIRED_COUNT', defaults.converterDesiredCount),
    frontendDesiredCount: count('FRONTEND_DESIRED_COUNT', defaults.frontendDesiredCount),
    frontendContainerPort: count('FRONTEND_CONTAINER_PORT', defaults.frontendContainerPort),
    bedrockModelId: required('ANTHROPIC_BEDROCK_MODEL_ID', defaults.bedrockModelId),
  };
  if (config.splitQueueName === config.conversionQueueName) {
    throw new Error('SPLIT_QUEUE_NAME and CONVERSION_QUEUE_NAME must differ');
  }
  if (new Set([
    config.splitterRepositoryName,
    config.converterRepositoryName,
    config.frontendRepositoryName,
  ]).size !== 3) {
    throw new Error('All ECR repository names must differ');
  }
  if (config.frontendContainerPort < 1 || config.frontendContainerPort > 65535) {
    throw new Error('FRONTEND_CONTAINER_PORT must be between 1 and 65535');
  }
  for (const [key, imageUri] of [
    ['SPLITTER_IMAGE_URI', config.splitterImageUri],
    ['CONVERTER_IMAGE_URI', config.converterImageUri],
    ['FRONTEND_IMAGE_URI', config.frontendImageUri],
  ] as const) {
    if (imageUri && !/@sha256:[a-f0-9]{64}$/.test(imageUri)) {
      throw new Error(`${key} must be an immutable image digest URI`);
    }
  }
  return config;
}
