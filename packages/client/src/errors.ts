export class DeploymentError extends Error {
  constructor(err: {
    code: string;
    message: string;
    name?: string;
    deploymentId?: string;
  }) {
    super(err.message);
    this.code = err.code;
    this.errorName = err.name;
    this.deploymentId = err.deploymentId;
    this.name = 'DeploymentError';
  }

  code: string;
  errorName: string | undefined;
  deploymentId: string | undefined;
}
