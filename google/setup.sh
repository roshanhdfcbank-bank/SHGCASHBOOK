#!/usr/bin/env bash
# Puts the SHG Cash Book on Google Cloud, or updates it. Run it in Google Cloud Shell: bash google/setup.sh
# It can be run again at any time: nothing that exists is deleted, and saved cash books stay.
set -euo pipefail
cd "$(dirname "$0")/.."

REGION="${REGION:-asia-south1}" # Mumbai
SERVICE=shg-cashbook
QUEUE=photo-readings
SECRET=google-free-key

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

PROJECT="${PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}"
if [ -z "$PROJECT" ] || [ "$PROJECT" = "(unset)" ]; then
  gcloud projects list --format='table(projectId,name)' || true
  read -r -p "Type the project ID to use: " PROJECT
fi
gcloud projects describe "$PROJECT" >/dev/null 2>&1 || stop "The project \"$PROJECT\" was not found. Create one at https://console.cloud.google.com/projectcreate and run this again."
NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
BILLING="$(gcloud billing projects describe "$PROJECT" --format='value(billingAccountName)' 2>/dev/null || true)"
[ -n "$BILLING" ] || stop "Billing is not switched on for \"$PROJECT\". Google asks for it even when only the free allowance is used. Switch it on at https://console.cloud.google.com/billing/linkedaccount?project=$PROJECT and run this again."

say "Project: $PROJECT, place: $REGION"
read -r -p "Go on with this project? (y/n) " yes
[ "$yes" = y ] || [ "$yes" = Y ] || stop "Stopped. Nothing was changed."

say "1 of 6  Switching on the Google services"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com storage.googleapis.com \
  cloudtasks.googleapis.com secretmanager.googleapis.com aiplatform.googleapis.com billingbudgets.googleapis.com --project="$PROJECT"

say "2 of 6  The app's own service account"
ACCOUNT="$SERVICE@$PROJECT.iam.gserviceaccount.com"
if ! gcloud iam service-accounts describe "$ACCOUNT" --project="$PROJECT" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$SERVICE" --display-name="SHG Cash Book" --project="$PROJECT"
  sleep 10 # Google needs a moment before the new account can be used
fi

# New projects do not let Google's builder build until it is told so
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$NUMBER-compute@developer.gserviceaccount.com" --role=roles/run.builder --condition=None >/dev/null \
  || echo "Going on without the builder permission; if step 6 fails, run this again in a few minutes."

say "3 of 6  Private storage for cash books and photos"
BOOKS="$PROJECT-shg-books"
SCANS="$PROJECT-shg-scans"
# A deleted or overwritten cash book can be brought back for 7 days; a deleted photo is gone at once.
bucket() {
  if ! gcloud storage buckets describe "gs://$1" --project="$PROJECT" >/dev/null 2>&1; then
    gcloud storage buckets create "gs://$1" --project="$PROJECT" --location="$REGION" --uniform-bucket-level-access --public-access-prevention --soft-delete-duration="$2"
  fi
  gcloud storage buckets add-iam-policy-binding "gs://$1" --member="serviceAccount:$ACCOUNT" --role=roles/storage.objectAdmin --project="$PROJECT" >/dev/null
}
bucket "$BOOKS" 7d
bucket "$SCANS" 0

say "4 of 6  The queue for photo readings"
gcloud tasks queues describe "$QUEUE" --location="$REGION" --project="$PROJECT" >/dev/null 2>&1 \
  || gcloud tasks queues create "$QUEUE" --location="$REGION" --project="$PROJECT" --max-attempts=3 --max-concurrent-dispatches=20 --max-dispatches-per-second=5
gcloud tasks queues add-iam-policy-binding "$QUEUE" --location="$REGION" --project="$PROJECT" --member="serviceAccount:$ACCOUNT" --role=roles/cloudtasks.enqueuer >/dev/null

say "5 of 6  Reading photos"
SECRETS=()
if gcloud secrets describe "$SECRET" --project="$PROJECT" >/dev/null 2>&1; then
  echo "A free Google key is already saved. Press Enter to keep it, or paste a new one."
else
  echo "Paste the free Gemini key from https://aistudio.google.com/apikey"
  echo "IMPORTANT: make that key in ANOTHER project, one without billing. A key of \"$PROJECT\" would cost money."
fi
read -r -s -p "Key (it is not shown while you paste; Enter for none): " KEY; echo
if [ -n "$KEY" ]; then
  gcloud secrets describe "$SECRET" --project="$PROJECT" >/dev/null 2>&1 || gcloud secrets create "$SECRET" --replication-policy=automatic --project="$PROJECT"
  printf %s "$KEY" | gcloud secrets versions add "$SECRET" --data-file=- --project="$PROJECT" >/dev/null
fi
unset KEY
if gcloud secrets describe "$SECRET" --project="$PROJECT" >/dev/null 2>&1; then
  gcloud secrets add-iam-policy-binding "$SECRET" --member="serviceAccount:$ACCOUNT" --role=roles/secretmanager.secretAccessor --project="$PROJECT" >/dev/null
  SECRETS=(--set-secrets="GOOGLE_FREE_KEY=$SECRET:latest")
fi
echo "When the free allowance of a day is used up, photos can be read for money (about 2 US cents each from January 2027)."
read -r -p "How many PAID photos a day at most? (Enter for 0 = never pay) " PAID
PAID="${PAID:-0}"
[[ "$PAID" =~ ^[0-9]+$ ]] || stop "Please run this again and type a number."
if [ "$PAID" -gt 0 ]; then
  gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$ACCOUNT" --role=roles/aiplatform.user --condition=None >/dev/null
fi

say "6 of 6  Building and starting the app (a few minutes)"
URL="https://$SERVICE-$NUMBER.$REGION.run.app"
gcloud run deploy "$SERVICE" --source=. --project="$PROJECT" --region="$REGION" --service-account="$ACCOUNT" --allow-unauthenticated \
  --cpu=1 --memory=1Gi --concurrency=40 --min-instances=0 --max-instances=3 --timeout=900 --quiet \
  --set-env-vars="BOOKS_BUCKET=$BOOKS,SCANS_BUCKET=$SCANS,TASKS_QUEUE=projects/$PROJECT/locations/$REGION/queues/$QUEUE,SERVICE_URL=$URL,GOOGLE_CLOUD_PROJECT=$PROJECT,SCAN_PAID_LIMIT=$PAID" \
  ${SECRETS[@]+"${SECRETS[@]}"}

# An e-mail when the month's bill reaches part of a small amount. It warns; it does not stop anything.
if ! gcloud billing budgets list --billing-account="${BILLING#billingAccounts/}" --format='value(displayName)' 2>/dev/null | grep -qx "SHG Cash Book"; then
  gcloud billing budgets create --billing-account="${BILLING#billingAccounts/}" --display-name="SHG Cash Book" --budget-amount=5 \
    --filter-projects="projects/$PROJECT" --threshold-rule=percent=0.2 --threshold-rule=percent=1.0 >/dev/null 2>&1 \
    || echo "The cost warning could not be set. Please make a budget at https://console.cloud.google.com/billing/budgets"
fi

if curl -fsS -o /dev/null "$URL/manifest.json"; then
  say "Ready. Your web link: $URL"
else
  stop "The app was started, but $URL does not answer yet. Wait a minute and open it in the browser."
fi
