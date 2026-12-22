#!/usr/bin/env bash

# stop on the first error, so a failed pull or build never gets committed and pushed
set -Eeuo pipefail
trap 'echo "Update FAILED at line $LINENO (exit $?): $BASH_COMMAND -- $(date)"' ERR

# --RPA_CP: API pulls (api_pull_test.py, fills report_card.duckdb), then rebuild the RPA JSONs
# (node scripts/build_views.js --RPA_CP), then rebuild the RPA workbooks:
# ridership (rpa_yr_n/build_rpa_yr_n_mta_ridership_xlsx.py) and MTA + PANYNJ bridge & tunnel crossings
# (rpa_yr_n/build_rpa_yr_n_bt_crossings_xlsx.py; its PANYNJ JSONs come from the full update). No Port Authority scrapes, no site build, no git.
# No flag: the full blog / report card update below.
if [[ "${1:-}" == "--RPA_CP" ]]; then
    echo "[RPA_CP] ===== RPA JSON update (run_updates.sh --RPA_CP) ====="
    echo "RPA_CP update call started: $(date)"

    # the RPA JSONs are written to SSTRP_DATA; don't run if that drive isn't mounted
    if [[ ! -d /mnt/16E592CD114CDCBB/Users/david/Documents/SSTRP_DATA ]]; then
        echo "RPA_CP skipped: SSTRP_DATA drive is not mounted -- $(date)"
        exit 1
    fi

    echo "[RPA_CP] Running API pulls.."
    cd /mnt/16E592CD114CDCBB/Users/david/Documents/SSTRP_DATA/report_card
    python3 api_pull_test.py

    echo "[RPA_CP] Creating RPA .jsons"
    cd /home/doke30/urban_blogs/UrbanBlogs/
    node scripts/build_views.js --RPA_CP

    echo "[RPA_CP] Creating RPA .xlsx"
    cd /mnt/16E592CD114CDCBB/Users/david/Documents/SSTRP_DATA/rpa_yr_n
    python3 build_rpa_yr_n_mta_ridership_xlsx.py
    python3 build_rpa_yr_n_bt_crossings_xlsx.py

    # timestamp of the last successful RPA_CP run (the every-3-days cron jobs check this)
    mkdir -p /home/doke30/.local/state
    touch /home/doke30/.local/state/urbanblogs_rpa_cp_last_run

    echo "RPA_CP update finished: $(date)"
    exit 0
elif [[ $# -gt 0 ]]; then
    echo "Unknown flag: $1 (use --RPA_CP, or no flag for the full update)"
    exit 1
fi

#=====================================================================================
#  REPORT CARD UPDATE (no flag): API pulls -> Port Authority scrapes -> build_views.js
#  (UrbanBlogs Report Card JSONs) -> site build -> git commit + push
#=====================================================================================
echo "[REPORT CARD] ===== Report Card update (run_updates.sh, no flag) ====="
echo "Report Card Update call started: $(date)" >> /home/doke30/urban_blogs/UrbanBlogs/run_updates.log

echo "Running data and graphics updates.."

cd /mnt/16E592CD114CDCBB/Users/david/Documents/SSTRP_DATA/report_card
sleep 0.5

echo "Running API pulls.."
python3 api_pull_test.py

sleep 0.5

cd "/home/doke30/urban_blogs/UrbanBlogs/"

echo "Pulling data from Port Authority + NJT (FTA monthly data)..."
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