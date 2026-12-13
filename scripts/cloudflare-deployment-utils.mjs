// Generated from cloudflare-deployment-utils.mts by npm run core:build. Do not edit directly.
function activeVersionIdFromLatestDeployment(deployments) {
  let latest;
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
export {
  activeVersionIdFromLatestDeployment
};
