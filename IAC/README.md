# PDF worker infrastructure

This CDK app creates one stack with an S3 bucket, two SQS queues, a DynamoDB
table, three ECR repositories, an ECS cluster, and three Fargate services. The
table uses `user_id` as its partition key and `type` as its sort key, as required
by the workers. The existing default VPC is looked up in the configured region;
tasks use public subnets and public IPs, with no inbound security-group rules.

## Configure and deploy

You need Node.js 20.12 or later, the AWS CLI, Docker, AWS credentials, a default
VPC in the selected region, and access to your chosen Bedrock model. Run these
commands in PowerShell from this directory.

1. Review the committed non-secret defaults in `lib/config.ts`. Choose resource
   names that are not already in use: this stack creates resources rather than
   importing existing ones. Environment variables can override these defaults
   for a specific local command or deployment.
2. Verify the AWS identity and bootstrap the account/region if needed:

   ```powershell
   aws sts get-caller-identity
   npx.cmd cdk bootstrap aws://ACCOUNT_ID/REGION
   npx.cmd cdk synth
   npx.cmd cdk diff
   npx.cmd cdk deploy
   ```

   The default VPC lookup requires AWS credentials and is cached in
   `cdk.context.json`. Review the diff, especially if updating an existing stack:
   changing resource names or moving resources between stacks can replace or
   delete resources. Deploying creates AWS resources and can incur charges.
3. Configure the GitHub Actions `AWS_ROLE_ARN` variable and an OIDC-enabled IAM
   role. Other GitHub variables are optional because `lib/config.ts` contains
   committed defaults. The role needs ECR push/read access and CDK CloudFormation
   deployment permissions.
4. On a push to `main`, the image workflow builds only the changed service.
   It pushes an immutable `sha-<commit>` tag, resolves the ECR digest, and passes
   that digest to `cdk deploy`. CDK registers the new task-definition revision
   and updates only the changed service. Current digest references for unchanged
   services are preserved before deployment.
5. For local deployment, the committed regular image tags are used. To deploy an
   exact image, set the corresponding `*_IMAGE_URI` environment variable to an
   ECR digest URI such as `repository@sha256:...`, then run `npx.cmd cdk deploy`.

## Configuration sources

`config.ts` defines, defaults, and validates CDK configuration. Values are
resolved in this order:

1. `process.env`, which is populated by the GitHub Actions step during CI.
2. Committed defaults in `lib/config.ts`.

GitHub Actions variables are not limited to the workflow that reads them. The
workflow passes them into the CDK process as environment variables, and
`config.ts` reads the same names through `process.env`.

Use GitHub:

- **Variables** for non-secret resource names, regions, task families, desired
  counts, container names, model IDs, and the OIDC role ARN.
- **Secrets** for genuinely confidential deployment inputs.
- **OIDC** instead of long-lived AWS access keys.

CDK-generated values are not repeated in GitHub configuration. Queue URLs,
table names, bucket names, and other resource references are passed directly
into ECS task definitions during synthesis. Runtime AWS authentication comes
from the ECS task role; AWS credentials must never be added to an application
`.env` file or image.

The service folders' `.env.example` files document values needed when running
those applications locally. Docker images do not copy deployment `.env` files.
When running in ECS, CDK supplies the required values:

| Service | Runtime values supplied by CDK |
| --- | --- |
| PDF analyser | AWS region, DynamoDB table, split/conversion queues, Bedrock model, project root |
| PDF converter | AWS region, DynamoDB table, conversion queue, S3 bucket, visibility timeout, Bedrock model, project root |
| Frontend | AWS region, DynamoDB table, split queue, S3 bucket, host/port |

Optional worker tuning values that the code already supplies defaults for, such
as `SDK_MAX_BUFFER_BYTES` and `MIN_DESIGN_PAGE_FREQUENCY`, only need to be added
to the task environment when the defaults must be overridden.

ECS services use the deployment circuit breaker without automatic rollback.
CloudFormation rollback is also disabled for image deployments, so a failed task
is visible instead of being silently replaced by the previous revision. The old
task-definition revision remains available for an explicit manual rollback.

The workflow does not store image digests in Git or GitHub between runs. Before
each CDK deployment it reads the image from each unchanged ECS service's active
task definition. A new digest replaces only the service whose folder changed.

The split queue receives jobs from an external producer; this stack does not
create one. The splitter expects an existing parent DynamoDB item for each job.
The queues are standard queues, which can deliver messages more than once or out
of order. A single converter task reduces concurrency but does not guarantee
per-document ordering.

## Removal

Stack-owned CloudFormation resources use the `DESTROY` removal policy, including
on replacement. Deleting the stack or replacing resources can permanently delete
table data, queued messages, and logs. S3 buckets and ECR repositories must be
emptied first or CloudFormation deletion can fail; this stack does not
automatically delete their contents. The existing default VPC is not owned by
this stack and is not deleted.

## Validation

```powershell
npm.cmd run build
npm.cmd test
```
