#!/usr/bin/env bash
# Builds site/dist and publishes it to the SolidityLab Amplify app (manual deploys, no Git connection).
#   APP_ID=<amplify app id> ./deploy.sh
# The app's redirect rules come from amplify-rules.json, which the build writes; they are applied here too.
set -euo pipefail
cd "$(dirname "$0")"
: "${APP_ID:?set APP_ID to the SolidityLab Amplify app id}"
BRANCH="${BRANCH:-main}"
REGION="${REGION:-us-east-1}"

npm ci --silent
npm run -s build

aws amplify update-app --app-id "$APP_ID" --region "$REGION" \
  --custom-rules file://amplify-rules.json \
  --custom-headers "$(cat customHttp.yml)" \
  --query 'app.name' --output text

ZIP="$(mktemp -t solidity-lab).zip"
(cd dist && zip -qr "$ZIP" .)
read -r JOB URL < <(aws amplify create-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --region "$REGION" \
  --query '[jobId,zipUploadUrl]' --output text)
curl -sf -X PUT -H "Content-Type: application/zip" --upload-file "$ZIP" "$URL"
aws amplify start-deployment --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB" --region "$REGION" >/dev/null

for _ in $(seq 1 60); do
  STATUS=$(aws amplify get-job --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB" --region "$REGION" \
    --query 'job.summary.status' --output text)
  case "$STATUS" in
    SUCCEED) echo "deployed job $JOB"; rm -f "$ZIP"; exit 0 ;;
    FAILED|CANCELLED) echo "job $JOB $STATUS" >&2; exit 1 ;;
  esac
  sleep 5
done
echo "job $JOB still $STATUS after 5 minutes" >&2
exit 1
