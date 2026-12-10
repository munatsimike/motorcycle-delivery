type DeployConfig = {
  rewrites: { source: string; destination: string }[];
  headers: { source: string; headers: { key: string; value: string }[] }[];
};

export function deploymentConfig(env: Record<string, string | undefined>): DeployConfig;
export const config: DeployConfig;
