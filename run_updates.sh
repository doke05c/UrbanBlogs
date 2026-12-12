#!/usr/bin/env bash

# stop on the first error, so a failed pull or build never gets committed and pushed
set -Eeuo pipefail
trap 'echo "Update FAILED at line $LINENO (exit $?): $BASH_COMMAND -- $(date)"' ERR

echo "Update call started: $(date)" >> /home/doke30/urban_blogs/UrbanBlogs/run_updates.log

echo "Running data and graphics updates.."

cd /mnt/16E592CD114CDCBB/Users/david/Documents/SSTRP_DATA/report_card
sleep 0.5

echo "Running API pulls.."
python3 api_pull_test.py

sleep 0.5

cd "/home/doke30/urban_blogs/UrbanBlogs/"

echo "Pulling data from Port Authority, NJ..."
python3 test_scrape_portauthority.py

python3 test_monthly_parse_path_myver.py
python3 test_monthly_parse_panynjbt_myver.py

echo "Running data view updates, creating .jsons"
node scripts/build_views.js

sleep 0.5

echo "Running build version of site"

npm run build

git add "src/*"
# "nothing to commit" is not an error, so only commit when something is staged
if ! git diff --cached --quiet; then
    git commit -m "routine update"
fi
git push