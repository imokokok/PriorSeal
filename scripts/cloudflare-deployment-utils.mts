export type CloudflareDeploymentVersion = { version_id: string; percentage: number };
export type CloudflareDeployment = { created_on: string; versions: CloudflareDeploymentVersion[] };

/** Returns the sole 100% version from the newest deployment, regardless of API list order. */
export function activeVersionIdFromLatestDeployment(deployments: readonly CloudflareDeployment[]): string | null {
  let latest: CloudflareDeployment | undefined;
  let latestTimestamp = Number.NEGATIVE_INFINITY;
  let latestTimestampIsAmbiguous = false;

  for (const deployment of deployments) {
    const timestamp = Date.parse(deployment.created_on);
    if (!Number.isFinite(timestamp)) return null;
    if (timestamp > latestTimestamp) {
      latest = deployment;
      latestTimestamp = timestamp;
      latestTimestampIsAmbiguous = false;
    } else if (timestamp === latestTimestamp) {
      latestTimestampIsAmbiguous = true;
    }
  }

  if (latestTimestampIsAmbiguous) return null;
  const activeVersions = latest?.versions.filter((version) => version.percentage === 100) ?? [];
  return activeVersions.length === 1 ? activeVersions[0].version_id : null;
}
