//node.js file to run scripts, 
//we want to create simple data pulls from database to make graphics quickly inbrowser
//api pulls -> py script -> duckdb -> build_views node.js -> json data pieces -> | browser to make graph
//GOAL: EVERYTHING AS BACKEND AS POSSIBLE! 

import duckdb from "duckdb"; // <- use duckdb sql
import fs from "fs"; // <- read file


const mta_api_db = new duckdb.Database("src/report_card.duckdb"); //<- load duckdb file
const mta_api_conn = mta_api_db.connect();


const path_monthly_db = new duckdb.Database(":memory:"); //<- load monthly PATH ridership
const path_monthly_conn = path_monthly_db.connect();


const panynj_monthly_db = new duckdb.Database(":memory:"); //<- load monthly PANYNJ crossings
const panynj_monthly_conn = panynj_monthly_db.connect();


const njt_monthly_db = new duckdb.Database(":memory:"); //<- load monthly NJT riderships
const njt_monthly_conn = panynj_monthly_db.connect();

// helper to asynchronously (put on queue) run sql query
function query(sql, db) {
  return new Promise((resolve, reject) => {
    db.all(sql, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

//=====================================================================================
//  ACCESS-A-RIDE (AAR) SOURCE, shared by the Report Card AND --RPA_CP
//  Every AAR number comes from the MTA NYCT Paratransit datasets, "ridership" column
//  (riders: clients + personal care attendants + guests on completed trips):
//    mta_nyct_paratransit_ridership_2016_2023     Oct 2016 - Dec 2023  https://data.ny.gov/Transportation/MTA-NYCT-Paratransit-Ridership-October-2016-2023/fn46-66ir/about_data
//    mta_nyct_paratransit_ridership_2024_present  Jan 2024 - present   https://data.ny.gov/Transportation/MTA-NYCT-Paratransit-Ridership-Beginning-2024/hasd-hdb7/about_data
//  NOT mta_overall_ridership_traffic (sayj-mze2) mode 'AAR': that counts SCHEDULED TRIPS
//  ("a measure of scheduled trips as an indicator of demand, rather than completed trips",
//  sayj-mze2 overview PDF, Data Collection Methodology). NOT mta_overall_ridership_traffic_old
//  (xfre-bxip) agency 'AAR' either: a monthly revenue-based figure, not daily.
//  Caveat (fn46-66ir overview): before 2022 only paid, manually reconciled trips were reported;
//  from 2022 all performed trips (performed trips run 2.5-6.6% above reconciled paid trips).
//=====================================================================================
const AAR_PARATRANSIT = {
    tables: ["mta_nyct_paratransit_ridership_2016_2023", "mta_nyct_paratransit_ridership_2024_present"],
    day_column: "day",
    ridership_column: "ridership",
};

//SQL: one row per day (day DATE, count), both paratransit tables, COMPLETE MONTHS ONLY.
//The 2024-present dataset is published a month at a time, so its last month is usually complete:
//cutoff = first day of the month AFTER the last complete month (the month of the latest day
//is kept only if the latest day is that month's last day).
function aar_paratransit_daily_sql() {
    const a = AAR_PARATRANSIT;
    const unioned = a.tables.map(t => `
            SELECT CAST(${a.day_column} AS DATE) AS day, ${a.ridership_column} AS ridership FROM ${t}`).join(`
            UNION ALL`);
    return `
        SELECT day, SUM(ridership) AS count
        FROM (${unioned}
        ) AS paratransit
        WHERE day < (
            SELECT date_trunc('month', MAX(day) + INTERVAL 1 DAY) FROM (${unioned}
            ) AS latest
        )
        GROUP BY day
    `;
}

//=====================================================================================
//=====================================================================================
//  RPA YR X UPDATE BRANCH SECTION, CREATES JSON DATA FOR rpa_YR_X.py
//  RUN WITH THIS!!!!! [ node scripts/build_views.js --RPA_CP ]
//
//  This whole section is an addendum/branch only. 
//  It does NOT run in direct service to the UrbanBlogs Report Card.
//  It sits above build() so that, when a flag
//  is given, it can run its own outputs and exit before the UrbanBlogs code below runs.
//
//  For each MTA sub-agency: the monthly average DAILY ridership, split by day type
//  (weekday / weekend / holiday / overall), one series per year, up to the latest FULL month
//  in mta_overall_ridership_traffic.
//
//
//  PRE-2020 DATA (2019 aggregators, one per sub-agency, see AGGREGATORS_2019 below):
//    Subway: https://dev.socrata.com/foundry/data.ny.gov/t69i-h2me  (hourly 2017-2019; 2019 pulled as daily totals)
//    Bus:    https://dev.socrata.com/foundry/data.ny.gov/98u6-vmgs  (hourly 2017-2019; 2019 pulled as daily totals)
//    AAR:    not an aggregator: ALL years come from the paratransit datasets (see E and AAR_PARATRANSIT)
//    LIRR / MNR: no daily 2019 source exists; back-calculated from https://dev.socrata.com/foundry/data.ny.gov/vxuj-8kew
//  ALTERNATIVE 2019 SOURCE, ALL MODES (see PCT_BASELINE_2019 below):
//    https://dev.socrata.com/foundry/data.ny.gov/vxuj-8kew  (MTA Daily Ridership 2020-2025, deprecated/static)
//    ridership / "% of comparable pre-pandemic day" = MTA's own 2019 monthly average for that day group
//  Incorporation into JSON exports IS prepared in this section, flags if data is missing
//
//
//  HOW EVERY NUMBER IS MADE (weekday / weekend / overall, per mode and year)
//
//  A. SHARED RULES
//    A1. Output value: monthly AVERAGE DAILY ridership, rounded to a whole number,
//        with num_days = how many days went into that average.
//    A2. Our holiday list (rpa_holiday_dates), used to sort days into day types:
//          New Year's Day, MLK Day, Presidents' Day, Memorial Day, Juneteenth (2021+ only),
//          Independence Day, Labor Day, Columbus Day, Veterans Day, Thanksgiving, Christmas.
//          Fixed-date holidays on a Saturday: that Saturday AND the Friday before are holidays.
//          Fixed-date holidays on a Sunday:   that Sunday AND the Monday after are holidays.
//          Dec 31 is a holiday when the next Jan 1 is a Saturday.
//          NOT holidays: day after Thanksgiving, Christmas Eve, New Year's Eve (unless above).
//    A3. Day types:
//          weekday = Mon-Fri, not on the holiday list
//          weekend = Sat-Sun, not on the holiday list
//          holiday = on the holiday list (any day of the week); not exported unless a mode's
//                    day_types includes "holiday" (none do now)
//          overall = every day of the month, holidays included
//
//  B. 2024-2026, SUBWAY / BUS / LIRR / MNR (AAR: see E)
//    Source: mta_overall_ridership_traffic (data.ny.gov sayj-mze2), rows for that mode,
//      summed per date.
//    Cutoff: only days before the first day of the month holding the table's latest date
//      (latest date across ALL modes). So the current, partial month is dropped. A month
//      that is complete but is also the latest month in the table is dropped too, until
//      a day of the next month arrives.
//    weekday / weekend / overall: plain average of that month's daily values of that
//      day type (rules A2, A3). All three from the same daily rows.
//
//  C. 2019, SUBWAY / BUS (true 2019 daily values, "aggregator" path)
//    Same code as B (same holiday list, same day types, plain averages); only the daily
//    source differs. All three day types come from the same daily rows.
//      Subway: mta_subway_daily_ridership_2019. One row per day = sum of the hourly
//              "ridership" in t69i-h2me for transit_mode = 'subway' (no SIR, no tram),
//              added up by Socrata when api_pull_test.py pulls it.
//      Bus:    mta_bus_daily_ridership_2019. One row per day = sum of the hourly
//              "ridership" in 98u6-vmgs, added up by Socrata. Runs ~5% below MTA's own
//              2019 bus figures.
//
//  D. 2019, LIRR / MNR (no daily 2019 data exists, "pct baseline" path)
//    weekday and weekend are BACK-CALCULATED; overall is NOT.
//    D1. Source for weekday/weekend: mta_daily_ridership_2020_2025 (vxuj-8kew), each day
//        Mar 2020 - Jan 2025: that day's ridership and its "% of comparable pre-pandemic day".
//        ridership / % = MTA's 2019 average for that day's month and day group.
//    D2. MTA's three day groups (rpa_mta_baseline_holiday_dates), applied to the 2020-2025 days:
//          sun/hol = Sundays, plus our holiday list (A2) WITHOUT Columbus Day and WITH the
//                    day after Thanksgiving (this matches how MTA groups days)
//          sat     = Saturdays not in sun/hol
//          wkday   = every other day
//    D3. For each (calendar month, group): the MEDIAN of ridership / % over all its days
//        with % >= 50% (PCT_BASELINE_2019.min_pct; lower % = bigger rounding error).
//    D4. 2019 weekday = the month's wkday value.
//          num_days = 2019 weekdays in that month under OUR list (A2, A3).
//    D5. 2019 weekend = (n_sat x sat + n_sun x sun/hol) / (n_sat + n_sun), where n_sat and
//          n_sun = that month's 2019 Saturdays and Sundays not on OUR list (A2).
//    D6. 2019 holiday (not exported now) = the month's sun/hol value.
//    D7. 2019 overall = the month's published 2019 total in mta_overall_ridership_traffic_old
//          (xfre-bxip, agency LIRR or MNR) / days in the month. num_days = days in the month.
//    D8. Because D4-D5 and D7 come from different sources, weekday + weekend + holiday,
//          weighted by days, does not exactly equal overall: within ~1.4% most months;
//          October (Columbus Day) about +2.5% to +3.7%; LIRR November about -2%.
//
//  E. ALL YEARS (2019 AND 2024-2026), AAR ("paratransit" path, mode daily_source "aar_paratransit")
//    Source: AAR_PARATRANSIT (top of file): mta_nyct_paratransit_ridership_2016_2023 (fn46-66ir)
//      + mta_nyct_paratransit_ridership_2024_present (hasd-hdb7), "ridership" (clients +
//      personal care attendants + guests) summed per day. Same measure in every year.
//      (NOT sayj-mze2's AAR = scheduled trips; ~13-25% below these riders.)
//    Cutoff: complete months only. The month of the latest day is kept only if that day
//      is the month's last day (hasd-hdb7 is published a month at a time).
//    weekday / weekend / overall: same code as B (rules A2, A3), all from the same daily rows.
//    Caveat: before 2022 only paid, manually reconciled trips were reported; from 2022 all
//      performed trips (2.5-6.6% higher, per the fn46-66ir overview), so 2019 may run a few % low.
//
//  2019 SOURCES BY MODE (short version):
//  ┌────────┬───────────────────────┬─────────────────────────────────────────────┐
//  │  Mode  │      2019 source      │                    Table                    │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ Subway │ C: hourly added up    │ mta_subway_daily_ridership_2019             │
//  │        │ per day, subway only  │                                             │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ Bus    │ C: hourly added up    │ mta_bus_daily_ridership_2019                │
//  │        │ per day               │                                             │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ AAR    │ E: daily ridership    │ mta_nyct_paratransit_ridership_2016_2023    │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ LIRR   │ D: weekday/weekend    │ mta_daily_ridership_2020_2025 (wkday/wkend) │
//  │        │ back-calculated;      │ mta_overall_ridership_traffic_old (overall) │
//  │        │ overall = total/days  │                                             │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ MNR    │ Same as LIRR          │ Same as LIRR                                │
//  └────────┴───────────────────────┴─────────────────────────────────────────────┘
//
//  2024-2026 SOURCES BY MODE (short version):
//  ┌────────┬───────────────────────┬─────────────────────────────────────────────┐
//  │  Mode  │   2024-2026 source    │                    Table                    │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ Subway │ B: daily ridership    │ mta_overall_ridership_traffic               │
//  │        │ (mode = 'Subway')     │                                             │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ Bus    │ B: daily ridership    │ mta_overall_ridership_traffic               │
//  │        │ (mode = 'Bus')        │                                             │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ AAR    │ E: daily ridership    │ mta_nyct_paratransit_ridership_2024_present │
//  │        │ (riders, not trips)   │                                             │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ LIRR   │ B: daily ridership    │ mta_overall_ridership_traffic               │
//  │        │ (mode = 'LIRR')       │                                             │
//  ├────────┼───────────────────────┼─────────────────────────────────────────────┤
//  │ MNR    │ B: daily ridership    │ mta_overall_ridership_traffic               │
//  │        │ (mode = 'MNR')        │                                             │
//  └────────┴───────────────────────┴─────────────────────────────────────────────┘
//  All modes: weekday, weekend and overall come from the same daily rows; the latest
//  (possibly partial) month is left out (see B, Cutoff; AAR: E, Cutoff).
//
//  F. 2024-2026, MTA BRIDGE & TUNNEL CROSSINGS (RPA_YR_X_BT_CROSSINGS below; no 2019, no day types)
//    Source: mta_bridge_traffic (data.ny.gov ebfx-2m7v), traffic_count, both directions, all
//      payment methods. Broken down by vehicle type (vehicle_class_category) instead of day type.
//    Days come from the "date" column, NOT transit_timestamp (in UTC since fall 2026).
//    Cutoff: same as B, the month holding the table's latest date is dropped.
//    Output per crossing (both directions together, and each direction on its own), vehicle type,
//      year, month: total crossings, num_days = calendar days in
//      the month, count = total / num_days (average daily crossings, every day of the month).
//    CRZ / non-CRZ sums and yearly averages are made from these in build_rpa_yr_n_bt_crossings_xlsx.py.
//    PANYNJ crossings are not exported here: that script reads the Report Card's
//      src/json/monthly_*_panynj_crossings_from_jan_2011.json files.
//=====================================================================================
//=====================================================================================

//where the RPA JSONs go: in SSTRP_DATA, outside this repo, so the site build and run_updates.sh never pick them up
const RPA_YR_X_OUT_DIR = "/mnt/16E592CD114CDCBB/Users/david/Documents/SSTRP_DATA/rpa_yr_n/rpa_yr_n_json";

//---- 2019 aggregators (one per sub-agency) ----
//2019 is not in mta_overall_ridership_traffic (it starts 2020-03-01). Each aggregator builds
//2019 DAILY totals from a finer-grained table: every row of the table that falls on a day is
//summed into that day's total (hourly rows, or day x hour x provider x borough rows, etc.).
//Fill in the table and column names to match how api_pull_test.py creates each table.
//  table:            DuckDB table name in report_card.duckdb
//  timestamp_column: the date/time column (anything CAST-able to DATE)
//  ridership_column: the column to sum per day
//  where:            optional extra SQL filter on the raw rows ("" for none)
const AGGREGATORS_2019 = {
    Subway: {
        year: 2019,
        table: "mta_subway_daily_ridership_2019",       //created in api_pull_test.py: one row per 2019 day,
        timestamp_column: "day",                        //summed by Socrata from t69i-h2me hourly rows
        ridership_column: "ridership",
        //subway rows only (no Staten Island Railway / tram): already filtered when pulled
        where: "",
    },
    Bus: {
        year: 2019,
        table: "mta_bus_daily_ridership_2019",          //created in api_pull_test.py: one row per 2019 day,
        timestamp_column: "day",                        //summed by Socrata from 98u6-vmgs hourly rows
        ridership_column: "ridership",
        //NOTE: excludes cash fares and fare evasion; check it against a 2020+ month before trusting it
        where: "",
    },
    //AAR: no aggregator; every AAR year comes from AAR_PARATRANSIT (rule E)
    //LIRR / MNR: no daily 2019 source exists, so no aggregator; they use PCT_BASELINE_2019 below
};

//---- 2019 pct baseline (back-calculated from vxuj-8kew, one table for all modes) ----
//vxuj-8kew gives each day (3/2020-1/2025) its ridership AND its "% of comparable pre-pandemic day".
//Per the dataset overview (methodology refreshed Feb 2023 for the whole dataset), that % compares
//the day to "the 2019 monthly average ridership for non-holiday weekdays, Saturday, and
//Sunday / holidays" for the same month. So ridership / pct = that 2019 average, and the median
//over all days of a (month, day group) recovers it.
//Checked 12/2026: implied values agree within ~1% (IQR) per group, no drift 2020-2025, and the
//ridership columns equal mta_overall_ridership_traffic exactly. Rebuilt 2019 monthly totals match
//the published monthly table within ~0.5% in most months (Subway/Bus/MNR), ~1% (LIRR); months with
//holidays can be off ~2% because MTA's 2019 holiday grouping isn't published.
//No AAR entry: vxuj-8kew's AAR is scheduled trips; AAR uses AAR_PARATRANSIT (rule E) instead.
//  table:       DuckDB table name in report_card.duckdb
//  date_column: the date column
//  min_pct:     ignore days below this % (the % is rounded to 2 decimals, so low % = big rounding error)
//  columns:     per mode, the ridership column and the % column (% stored as a fraction, e.g. 0.48)
const PCT_BASELINE_2019 = {
    year: 2019,
    table: "mta_daily_ridership_2020_2025",  //created in api_pull_test.py
    date_column: "date",
    min_pct: 0.5,
    columns: {                                //names as Socrata gives them (and as api_pull_test.py stores them)
        Subway: { ridership: "subways_total_estimated_ridership",     pct: "subways_of_comparable_pre_pandemic_day" },
        Bus:    { ridership: "buses_total_estimated_ridersip",        pct: "buses_of_comparable_pre_pandemic_day" }, //"ridersip" [sic]
        LIRR:   { ridership: "lirr_total_estimated_ridership",        pct: "lirr_of_comparable_pre_pandemic_day" },
        MNR:    { ridership: "metro_north_total_estimated_ridership", pct: "metro_north_of_comparable_pre_pandemic_day" },
    },
};

//---- 2019 "overall" for the pct-baseline path ----
//overall is not back-calculated: it is the published 2019 monthly total / days in month, from the
//monthly table (data.ny.gov xfre-bxip). agencies = the table's agency values that make up each mode.
const OVERALL_2019_MONTHLY = {
    table: "mta_overall_ridership_traffic_old",
    agencies: {
        Subway: ["Subway"],
        Bus:    ["NYCT Bus", "MTA Bus"],
        LIRR:   ["LIRR"],
        MNR:    ["MNR"],
    },
};

//one entry per sub-agency. mode = the value in mta_overall_ridership_traffic.mode
//2019 comes from at most ONE of these (both on = error):
//  use_2019_aggregator:   2019 from AGGREGATORS_2019[mode] (finer-grained 2019 table, true daily totals)
//  use_2019_pct_baseline: 2019 from PCT_BASELINE_2019 (back-calculated MTA 2019 monthly averages)
//Subway / Bus: true daily 2019 totals from their hourly tables (aggregator).
//AAR: daily_source "aar_paratransit": every year (2019 included) from AAR_PARATRANSIT, no 2019 switch.
//LIRR / MNR: no daily 2019 source exists, so 2019 is back-calculated (pct baseline).
//If a switched-on table is not in report_card.duckdb yet, --RPA_CP warns and leaves 2019 empty.
const RPA_YR_X_MODES = [
    { mode: "Subway", label: "subway", years: [2019, 2024, 2025, 2026], day_types: ["weekday", "weekend", "overall"], use_2019_aggregator: true,  use_2019_pct_baseline: false },
    { mode: "Bus",    label: "bus",    years: [2019, 2024, 2025, 2026], day_types: ["weekday", "weekend", "overall"], use_2019_aggregator: true,  use_2019_pct_baseline: false },
    { mode: "AAR",    label: "aar",    years: [2019, 2024, 2025, 2026], day_types: ["weekday", "weekend", "overall"], use_2019_aggregator: false, use_2019_pct_baseline: false, daily_source: "aar_paratransit" },
    { mode: "LIRR",   label: "lirr",   years: [2019, 2024, 2025, 2026], day_types: ["weekday", "weekend", "overall"], use_2019_aggregator: false, use_2019_pct_baseline: true  },
    { mode: "MNR",    label: "mnrr",   years: [2019, 2024, 2025, 2026], day_types: ["weekday", "weekend", "overall"], use_2019_aggregator: false, use_2019_pct_baseline: true  },
];

//---- holidays ----
//US federal holidays (plus Juneteenth from 2021). Both the real date and the observed
//date (Sat -> Fri before, Sun -> Mon after) are marked as holidays.
function nth_weekday_of_month(year, month, weekday, n) { //month 0-11, weekday 0=Sun, n=-1 for last
    if (n > 0) {
        const first = new Date(Date.UTC(year, month, 1));
        return new Date(Date.UTC(year, month, 1 + ((weekday - first.getUTCDay() + 7) % 7) + 7 * (n - 1)));
    }
    const last = new Date(Date.UTC(year, month + 1, 0));
    return new Date(Date.UTC(year, month, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7)));
}

function rpa_holiday_dates(years) {
    const dates = new Set();
    const iso = d => d.toISOString().slice(0, 10);

    for (const year of years) {
        const fixed = [[0, 1], [6, 4], [10, 11], [11, 25]]; //New Year's, Independence, Veterans, Christmas
        if (year >= 2021) fixed.push([5, 19]); //Juneteenth

        for (const [month, day] of fixed) {
            const d = new Date(Date.UTC(year, month, day));
            dates.add(iso(d));
            if (d.getUTCDay() === 6) dates.add(iso(new Date(Date.UTC(year, month, day - 1))));
            if (d.getUTCDay() === 0) dates.add(iso(new Date(Date.UTC(year, month, day + 1))));
        }

        dates.add(iso(nth_weekday_of_month(year, 0, 1, 3)));   //MLK Day
        dates.add(iso(nth_weekday_of_month(year, 1, 1, 3)));   //Presidents' Day
        dates.add(iso(nth_weekday_of_month(year, 4, 1, -1)));  //Memorial Day
        dates.add(iso(nth_weekday_of_month(year, 8, 1, 1)));   //Labor Day
        dates.add(iso(nth_weekday_of_month(year, 9, 1, 2)));   //Columbus / Indigenous Peoples' Day
        dates.add(iso(nth_weekday_of_month(year, 10, 4, 4)));  //Thanksgiving
    }
    //New Year's Day on a Saturday is observed on Dec 31 of the year before
    for (const year of years) {
        if (new Date(Date.UTC(year + 1, 0, 1)).getUTCDay() === 6) dates.add(`${year}-12-31`);
    }
    return [...dates].sort();
}

//SQL for one row per day: (day DATE, count). Comes from the daily table, the mode's 2019 aggregator,
//or (AAR, daily_source "aar_paratransit") the paratransit datasets for every year.
function rpa_daily_source_sql(mode_config, years, source) {
    const year_list = years.join(", ");
    if (source === "daily" && mode_config.daily_source === "aar_paratransit") {
        return `
            SELECT day, count
            FROM (${aar_paratransit_daily_sql()})
            WHERE year(day) IN (${year_list})
        `;
    }
    if (source === "daily" && mode_config.daily_source !== undefined) {
        throw new Error(`${mode_config.label}: unknown daily_source "${mode_config.daily_source}"`);
    }
    if (source === "aggregator_2019") {
        const a = AGGREGATORS_2019[mode_config.mode];
        return `
            SELECT
                CAST(${a.timestamp_column} AS DATE) AS day,
                SUM(${a.ridership_column}) AS count
            FROM ${a.table}
            WHERE year(CAST(${a.timestamp_column} AS DATE)) IN (${year_list})
                ${a.where ? `AND (${a.where})` : ""}
            GROUP BY day
        `;
    }
    return `
        SELECT
            CAST(date AS DATE) AS day,
            SUM(count) AS count
        FROM mta_overall_ridership_traffic
        WHERE mode = '${mode_config.mode}'
            AND year(CAST(date AS DATE)) IN (${year_list})
            AND CAST(date AS DATE) < (
                SELECT date_trunc('month', MAX(CAST(date AS DATE))) FROM mta_overall_ridership_traffic
            )
        GROUP BY day
    `;
}

//monthly average daily ridership by (year, month, day_type) for one source
async function rpa_monthly_avg_by_day_type(mode_config, years, source) {
    if (years.length === 0) return [];

    const holiday_list = rpa_holiday_dates(years).map(d => `DATE '${d}'`).join(", ");

    return await query(`
        WITH daily AS (
            ${rpa_daily_source_sql(mode_config, years, source)}
        ),

        typed AS (
            SELECT
                day,
                count,
                CASE
                    WHEN day IN (${holiday_list}) THEN 'holiday'
                    WHEN isodow(day) >= 6 THEN 'weekend'
                    ELSE 'weekday'
                END AS day_type
            FROM daily

            UNION ALL

            --"overall": every day of the month, holidays included
            SELECT day, count, 'overall' AS day_type
            FROM daily
        )

        SELECT
            CAST(year(day) AS INTEGER) AS year,
            strftime(day, '%m') AS month,
            day_type,
            ROUND(AVG(count)) AS avg_daily_count,
            CAST(COUNT(*) AS INTEGER) AS num_days
        FROM typed
        GROUP BY year, month, day_type
        ORDER BY year, month, day_type;
    `, mta_api_conn);
}

async function rpa_table_exists(table_name) {
    const rows = await query(`
        SELECT COUNT(*) AS n FROM duckdb_tables() WHERE table_name = '${table_name}'
    `, mta_api_conn);
    return Number(rows[0].n) > 0;
}

async function rpa_missing_columns(table_name, column_names) {
    const rows = await query(`
        SELECT column_name FROM duckdb_columns() WHERE table_name = '${table_name}'
    `, mta_api_conn);
    const have = new Set(rows.map(r => r.column_name));
    return column_names.filter(c => !have.has(c));
}

//MTA's day groups for the pct baseline. Checked against vxuj-8kew: MTA treats our federal list
//MINUS Columbus Day, PLUS the day after Thanksgiving, as "Sunday / holiday" days.
function rpa_mta_baseline_holiday_dates(years) {
    const iso = d => d.toISOString().slice(0, 10);
    const dates = new Set(rpa_holiday_dates(years));
    for (const year of years) {
        dates.delete(iso(nth_weekday_of_month(year, 9, 1, 2)));                       //Columbus Day: weekday to MTA
        const thanksgiving = nth_weekday_of_month(year, 10, 4, 4);
        dates.add(iso(new Date(Date.UTC(year, 10, thanksgiving.getUTCDate() + 1))));  //day after Thanksgiving
    }
    return [...dates].sort();
}

//2019 rows (same shape as rpa_monthly_avg_by_day_type) back-calculated from PCT_BASELINE_2019.
//  weekday = MTA non-holiday weekday baseline
//  weekend = Saturday and Sunday/holiday baselines, weighted by the month's Saturdays and Sundays
//            that are not holidays (our holiday list)
//  holiday = MTA Sunday/holiday baseline (approximate: MTA folds holidays in with Sundays)
//  overall = NOT back-calculated: the published 2019 monthly total (OVERALL_2019_MONTHLY) / days in month
async function rpa_pct_baseline_2019_rows(mode_config) {
    const b = PCT_BASELINE_2019;
    const cols = b.columns[mode_config.mode];
    if (cols === undefined) {
        throw new Error(`${mode_config.label}: use_2019_pct_baseline is on, but PCT_BASELINE_2019.columns has no entry for "${mode_config.mode}"`);
    }
    if (!(await rpa_table_exists(b.table))) {
        throw new Error(`${mode_config.label}: 2019 pct baseline is on, but table "${b.table}" is not in report_card.duckdb`);
    }
    const missing = await rpa_missing_columns(b.table, [b.date_column, cols.ridership, cols.pct]);
    if (missing.length > 0) {
        throw new Error(`${mode_config.label}: 2019 pct baseline is on, but table "${b.table}" is missing column(s): ${missing.join(", ")}`);
    }

    const span = await query(`
        SELECT CAST(year(MIN(CAST(${b.date_column} AS DATE))) AS INTEGER) AS y0,
               CAST(year(MAX(CAST(${b.date_column} AS DATE))) AS INTEGER) AS y1
        FROM ${b.table}
    `, mta_api_conn);
    const table_years = [];
    for (let y = Number(span[0].y0); y <= Number(span[0].y1); y++) table_years.push(y);
    const mta_holidays = rpa_mta_baseline_holiday_dates(table_years).map(d => `DATE '${d}'`).join(", ");

    const baselines = await query(`
        WITH src AS (
            SELECT
                CAST(${b.date_column} AS DATE) AS day,
                CAST(${cols.ridership} AS DOUBLE) AS ridership,
                CAST(${cols.pct} AS DOUBLE) AS pct
            FROM ${b.table}
            WHERE ${cols.ridership} IS NOT NULL AND ${cols.pct} IS NOT NULL
        )
        SELECT
            CAST(month(day) AS INTEGER) AS month,
            CASE
                WHEN day IN (${mta_holidays}) OR isodow(day) = 7 THEN 'sunhol'
                WHEN isodow(day) = 6 THEN 'sat'
                ELSE 'wkday'
            END AS mta_group,
            median(ridership / pct) AS baseline,
            CAST(COUNT(*) AS INTEGER) AS n_days_used,
            max(pct) AS max_pct
        FROM src
        WHERE pct >= ${b.min_pct}
        GROUP BY ALL
    `, mta_api_conn);

    if (baselines.some(r => Number(r.max_pct) > 5)) {
        throw new Error(`${mode_config.label}: "${cols.pct}" looks like whole percents (e.g. 48), expected fractions (0.48)`);
    }
    const base = {};
    for (const r of baselines) base[`${r.month}|${r.mta_group}`] = Number(r.baseline);

    const year = b.year;
    const ours = new Set(rpa_holiday_dates([year]));
    const monthly_totals = await rpa_overall_monthly_totals(mode_config, year);
    const out = [];

    for (let month = 1; month <= 12; month++) {
        const get = g => {
            const v = base[`${month}|${g}`];
            if (v === undefined) throw new Error(`${mode_config.label}: no pct-baseline days for month ${month}, group ${g} (min_pct ${b.min_pct})`);
            return v;
        };
        const counts = { weekday: 0, sat: 0, sun: 0, holiday: 0 };
        let overall_days = 0;

        for (let d = new Date(Date.UTC(year, month - 1, 1)); d.getUTCMonth() === month - 1; d.setUTCDate(d.getUTCDate() + 1)) {
            const iso = d.toISOString().slice(0, 10), dow = d.getUTCDay();
            if (ours.has(iso)) counts.holiday++;
            else if (dow === 6) counts.sat++;
            else if (dow === 0) counts.sun++;
            else counts.weekday++;
            overall_days++;
        }
        if (monthly_totals[month] === undefined) {
            throw new Error(`${mode_config.label}: no ${year}-${String(month).padStart(2, "0")} total in ${OVERALL_2019_MONTHLY.table} for agencies ${OVERALL_2019_MONTHLY.agencies[mode_config.mode].join(", ")}`);
        }

        const mm = String(month).padStart(2, "0");
        const weekend_days = counts.sat + counts.sun;
        out.push({ year, month: mm, day_type: "weekday", avg_daily_count: Math.round(get("wkday")), num_days: counts.weekday });
        out.push({ year, month: mm, day_type: "weekend", avg_daily_count: Math.round((counts.sat * get("sat") + counts.sun * get("sunhol")) / weekend_days), num_days: weekend_days });
        if (counts.holiday > 0) out.push({ year, month: mm, day_type: "holiday", avg_daily_count: Math.round(get("sunhol")), num_days: counts.holiday });
        out.push({ year, month: mm, day_type: "overall", avg_daily_count: Math.round(monthly_totals[month] / overall_days), num_days: overall_days });
    }
    return out;
}

//{month (1-12): published monthly total} for one mode and year, from OVERALL_2019_MONTHLY
async function rpa_overall_monthly_totals(mode_config, year) {
    const o = OVERALL_2019_MONTHLY;
    const agencies = o.agencies[mode_config.mode];
    if (agencies === undefined) {
        throw new Error(`${mode_config.label}: OVERALL_2019_MONTHLY.agencies has no entry for "${mode_config.mode}"`);
    }
    const rows = await query(`
        SELECT CAST(month(month) AS INTEGER) AS m, SUM(ridership) AS total
        FROM ${o.table}
        WHERE year(month) = ${year}
            AND agency IN (${agencies.map(a => `'${a}'`).join(", ")})
        GROUP BY m
    `, mta_api_conn);
    const totals = {};
    for (const r of rows) totals[Number(r.m)] = Number(r.total);
    return totals;
}

//function: one mode config in, one JSON out
async function export_rpa_yr_x_ridership(mode_config) {
    if (mode_config.use_2019_aggregator && mode_config.use_2019_pct_baseline) {
        throw new Error(`${mode_config.label}: use_2019_aggregator and use_2019_pct_baseline are both on; pick one`);
    }
    if (mode_config.daily_source === "aar_paratransit" && (mode_config.use_2019_aggregator || mode_config.use_2019_pct_baseline)) {
        throw new Error(`${mode_config.label}: daily_source "aar_paratransit" already covers 2019; turn the 2019 switches off`);
    }
    if (mode_config.daily_source === "aar_paratransit") {
        for (const t of AAR_PARATRANSIT.tables) {
            if (!(await rpa_table_exists(t))) {
                throw new Error(`${mode_config.label}: table "${t}" is not in report_card.duckdb yet (run api_pull_test.py)`);
            }
        }
    }

    const agg = AGGREGATORS_2019[mode_config.mode];
    let use_agg = mode_config.use_2019_aggregator && agg !== undefined && mode_config.years.includes(agg.year);

    if (mode_config.use_2019_aggregator && agg === undefined) {
        throw new Error(`${mode_config.label}: use_2019_aggregator is on, but AGGREGATORS_2019 has no entry for "${mode_config.mode}"`);
    }

    let use_pct = mode_config.use_2019_pct_baseline === true && mode_config.years.includes(PCT_BASELINE_2019.year);

    //a switched-on 2019 source whose table has not been pulled into report_card.duckdb yet:
    //warn and leave 2019 empty for this mode (instead of failing the whole --RPA_CP run)
    if (use_agg && !(await rpa_table_exists(agg.table))) {
        console.warn(`RPA_CP: ${mode_config.label}: 2019 aggregator is on, but table "${agg.table}" is not in report_card.duckdb yet; 2019 left empty`);
        use_agg = false;
    }
    if (use_pct && !(await rpa_table_exists(PCT_BASELINE_2019.table))) {
        console.warn(`RPA_CP: ${mode_config.label}: 2019 pct baseline is on, but table "${PCT_BASELINE_2019.table}" is not in report_card.duckdb yet; 2019 left empty`);
        use_pct = false;
    }
    const year_2019_switched_on = mode_config.use_2019_aggregator || mode_config.use_2019_pct_baseline;

    const daily_years = mode_config.years.filter(y => !(year_2019_switched_on && y === 2019));
    const agg_years = use_agg ? [agg.year] : [];

    const rows = [
        ...(await rpa_monthly_avg_by_day_type(mode_config, daily_years, "daily")),
        ...(await rpa_monthly_avg_by_day_type(mode_config, agg_years, "aggregator_2019")),
        ...(use_pct ? await rpa_pct_baseline_2019_rows(mode_config) : []),
    ];

    //shape: { weekday: { "2024": [{month, count, num_days}, ...], ... }, weekend: {...} }
    const output = {
        mode: mode_config.mode,
        metric: "monthly average daily ridership",
        sources: {
            daily: mode_config.daily_source === "aar_paratransit"
                ? `${AAR_PARATRANSIT.tables.join(" + ")} ("${AAR_PARATRANSIT.ridership_column}": riders, all years)`
                : "mta_overall_ridership_traffic",
            ...(use_agg ? { [agg.year]: agg.table } : {}),
            ...(use_pct ? { [PCT_BASELINE_2019.year]: `${PCT_BASELINE_2019.table} (2019 weekday/weekend/holiday back-calculated from ridership / % of comparable pre-pandemic day); ${OVERALL_2019_MONTHLY.table} (2019 overall = monthly total / days in month)` } : {}),
        },
    };
    for (const day_type of mode_config.day_types) {
        output[day_type] = {};
        for (const year of mode_config.years) output[day_type][year] = [];
    }

    for (const row of rows) {
        if (!(row.day_type in output) || !(row.year in output[row.day_type])) continue;
        output[row.day_type][row.year].push({
            month: row.month,
            count: Number(row.avg_daily_count),
            num_days: Number(row.num_days),
        });
    }

    for (const day_type of mode_config.day_types) {
        for (const year of mode_config.years) {
            if (output[day_type][year].length === 0) {
                console.warn(`RPA_CP: no ${day_type} data for ${mode_config.label} in ${year}`);
            }
        }
    }

    fs.mkdirSync(RPA_YR_X_OUT_DIR, { recursive: true });
    fs.writeFileSync(
        `${RPA_YR_X_OUT_DIR}/monthly_avg_daily_${mode_config.label}_ridership_by_day_type.json`,
        JSON.stringify(output)
    );
}

//---- MTA bridge & tunnel crossings by vehicle type (rule F) ----
const RPA_YR_X_BT_CROSSINGS = {
    table: "mta_bridge_traffic",
    years: [2024, 2025, 2026],
    total_label: "Total Vehicles",
    file: "monthly_avg_daily_mta_bt_crossings_by_vehicle_type.json",
};

async function export_rpa_yr_x_bt_crossings() {
    const b = RPA_YR_X_BT_CROSSINGS;
    const in_range = `
        year(date) IN (${b.years.join(", ")})
        AND date < (SELECT date_trunc('month', MAX(date)) FROM ${b.table})
    `;

    //every exported month must have every one of its days, or total / days in month would be too low
    const incomplete = await query(`
        SELECT strftime(date, '%Y-%m') AS month
        FROM ${b.table}
        WHERE ${in_range}
        GROUP BY month
        HAVING COUNT(DISTINCT date) <> day(last_day(MIN(date)))
        ORDER BY month;
    `, mta_api_conn);
    if (incomplete.length > 0) {
        throw new Error(`${b.table}: days are missing in ${incomplete.map(r => r.month).join(", ")} (run api_pull_test.py)`);
    }

    //one row per crossing, direction (plus both together: NULL), vehicle type (plus the total of all types), and month
    const rows = await query(`
        SELECT
            facility,
            direction,
            COALESCE(vehicle_class_category, '${b.total_label}') AS vehicle_type,
            CAST(year(date) AS INTEGER) AS year,
            strftime(date, '%m') AS month,
            CAST(SUM(traffic_count) AS DOUBLE) AS total,
            CAST(day(last_day(MIN(date))) AS INTEGER) AS num_days
        FROM ${b.table}
        WHERE ${in_range}
        GROUP BY GROUPING SETS (
            (facility, year(date), strftime(date, '%m'), vehicle_class_category),
            (facility, year(date), strftime(date, '%m')),
            (facility, direction, year(date), strftime(date, '%m'), vehicle_class_category),
            (facility, direction, year(date), strftime(date, '%m'))
        )
        ORDER BY facility, direction, vehicle_type, year, month;
    `, mta_api_conn);

    //which of MTA's vehicle classes make up each vehicle type (shown on the sheets)
    const classes = await query(`
        SELECT DISTINCT vehicle_class, vehicle_class_description AS description, vehicle_class_category AS category
        FROM ${b.table}
        WHERE ${in_range}
        ORDER BY vehicle_class;
    `, mta_api_conn);
    const vehicle_classes = {};
    for (const c of classes) (vehicle_classes[c.category] ??= []).push(c.description);

    //shape: { crossings: { "Queens Midtown Tunnel": { "Car": { "2024": [{month, total, count, num_days}, ...] } } },
    //         directions: { "Queens Midtown Tunnel": { "Westbound to Manhattan": { "Car": ...same as above } } } }
    const crossings = {};
    const directions = {};
    for (const row of rows) {
        const by_type = row.direction === null
            ? crossings[row.facility] ??= {}
            : (directions[row.facility] ??= {})[row.direction] ??= {};
        const by_year = by_type[row.vehicle_type] ??= Object.fromEntries(b.years.map(y => [y, []]));
        by_year[row.year].push({
            month: row.month,
            total: row.total,
            count: Math.round(row.total / row.num_days),
            num_days: row.num_days,
        });
    }

    fs.mkdirSync(RPA_YR_X_OUT_DIR, { recursive: true });
    fs.writeFileSync(`${RPA_YR_X_OUT_DIR}/${b.file}`, JSON.stringify({
        mode: "MTA Bridges & Tunnels",
        metric: "monthly average daily crossings by vehicle type",
        sources: { daily: `${b.table} (data.ny.gov ebfx-2m7v, MTA Bridges and Tunnels Hourly Crossings; both directions)` },
        vehicle_classes,
        crossings,
        directions,
    }));
}

//--RPA_CP output: every RPA year-X JSON
async function build_rpa_cp() {
    for (const mode_config of RPA_YR_X_MODES) {
        await export_rpa_yr_x_ridership(mode_config);
    }
    await export_rpa_yr_x_bt_crossings();
}

//=====================================================================================
//  END RPA YR X UPDATE BRANCH SECTION
//=====================================================================================


//=====================================================================================
//  OUTPUT FLAGS
//  no flag     -> UrbanBlogs material (falls through to the original code below)
//  --RPA_CP    -> RPA year-X JSONs only, then exits before the UrbanBlogs code runs
//  add a new output type by adding a "--FLAG": function entry here
//=====================================================================================
const OUTPUT_FLAGS = {
    "--RPA_CP": build_rpa_cp,
};

const requested_flags = process.argv.slice(2);
const unknown_flags = requested_flags.filter(flag => !(flag in OUTPUT_FLAGS));

if (unknown_flags.length > 0) {
    console.error(`Unknown flag(s): ${unknown_flags.join(", ")}. Known flags: ${Object.keys(OUTPUT_FLAGS).join(", ")} (or no flag for UrbanBlogs).`);
    process.exit(1);
}

if (requested_flags.length > 0) {
    for (const flag of requested_flags) {
        await OUTPUT_FLAGS[flag]();
    }
    process.exit(0);
}

//=====================================================================================
//  END OUTPUT FLAGS (no flag given: UrbanBlogs code continues below)
//=====================================================================================

//build() creates all the json items of the stuff we actually wanna graph/display
async function build() {

    //entire history of monthly subway entries since 03/2020
    const monthly_subway_entries_from_mar_2020 = await query(`
        WITH max_date AS (
            SELECT MAX(CAST(date AS DATE)) AS max_d
            FROM mta_overall_ridership_traffic
        ),

        cutoff AS (
            SELECT date_trunc('month', max_d) AS cutoff_date
            FROM max_date
        )

        SELECT
            strftime(date, '%Y-%m') AS month,
            SUM(count) AS count,
        
        FROM mta_overall_ridership_traffic

        WHERE mode = 'Subway'
            AND CAST(date AS DATE) >= DATE '2020-03-01'
            AND CAST(date AS DATE) < (SELECT cutoff_date FROM cutoff)
        
        GROUP BY month
        ORDER BY month;
    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/monthly_subway_entries_from_mar_2020.json",
        JSON.stringify(monthly_subway_entries_from_mar_2020)
    );

    //entire history of monthly lirr entries since 03/2020
    const monthly_lirr_entries_from_mar_2020 = await query(`
        WITH max_date AS (
            SELECT MAX(CAST(date AS DATE)) AS max_d
            FROM mta_overall_ridership_traffic
        ),

        cutoff AS (
            SELECT date_trunc('month', max_d) AS cutoff_date
            FROM max_date
        )

        SELECT
            strftime(date, '%Y-%m') AS month,
            SUM(count) AS count,
        
        FROM mta_overall_ridership_traffic

        WHERE mode = 'LIRR'
            AND CAST(date AS DATE) >= DATE '2020-03-01'
            AND CAST(date AS DATE) < (SELECT cutoff_date FROM cutoff)
        
        GROUP BY month
        ORDER BY month;
    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/monthly_lirr_entries_from_mar_2020.json",
        JSON.stringify(monthly_lirr_entries_from_mar_2020)
    );

    //entire history of monthly mnr entries since 03/2020
    const monthly_mnr_entries_from_mar_2020 = await query(`
        WITH max_date AS (
            SELECT MAX(CAST(date AS DATE)) AS max_d
            FROM mta_overall_ridership_traffic
        ),

        cutoff AS (
            SELECT date_trunc('month', max_d) AS cutoff_date
            FROM max_date
        )

        SELECT
            strftime(date, '%Y-%m') AS month,
            SUM(count) AS count,
        
        FROM mta_overall_ridership_traffic

        WHERE mode = 'MNR'
            AND CAST(date AS DATE) >= DATE '2020-03-01'
            AND CAST(date AS DATE) < (SELECT cutoff_date FROM cutoff)
        
        GROUP BY month
        ORDER BY month;
    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/monthly_mnr_entries_from_mar_2020.json",
        JSON.stringify(monthly_mnr_entries_from_mar_2020)
    );

    //entire history of monthly sir entries since 03/2020
    const monthly_sir_entries_from_mar_2020 = await query(`
        WITH max_date AS (
            SELECT MAX(CAST(date AS DATE)) AS max_d
            FROM mta_overall_ridership_traffic
        ),

        cutoff AS (
            SELECT date_trunc('month', max_d) AS cutoff_date
            FROM max_date
        )

        SELECT
            strftime(date, '%Y-%m') AS month,
            SUM(count) AS count,
        
        FROM mta_overall_ridership_traffic

        WHERE mode = 'SIR'
            AND CAST(date AS DATE) >= DATE '2020-03-01'
            AND CAST(date AS DATE) < (SELECT cutoff_date FROM cutoff)
        
        GROUP BY month
        ORDER BY month;
    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/monthly_sir_entries_from_mar_2020.json",
        JSON.stringify(monthly_sir_entries_from_mar_2020)
    );

    //entire history of monthly bus entries since 03/2020
    const monthly_bus_entries_from_mar_2020 = await query(`
        WITH max_date AS (
            SELECT MAX(CAST(date AS DATE)) AS max_d
            FROM mta_overall_ridership_traffic
        ),

        cutoff AS (
            SELECT date_trunc('month', max_d) AS cutoff_date
            FROM max_date
        )

        SELECT
            strftime(date, '%Y-%m') AS month,
            SUM(count) AS count,
        
        FROM mta_overall_ridership_traffic

        WHERE mode = 'Bus'
            AND CAST(date AS DATE) >= DATE '2020-03-01'
            AND CAST(date AS DATE) < (SELECT cutoff_date FROM cutoff)
        
        GROUP BY month
        ORDER BY month;
    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/monthly_bus_entries_from_mar_2020.json",
        JSON.stringify(monthly_bus_entries_from_mar_2020)
    );

    //entire history of monthly aar ridership since 03/2020
    //from the paratransit datasets ("ridership"), NOT sayj-mze2 (scheduled trips): see AAR_PARATRANSIT
    const monthly_aar_entries_from_mar_2020 = await query(`
        SELECT
            strftime(day, '%Y-%m') AS month,
            SUM(count) AS count

        FROM (${aar_paratransit_daily_sql()})

        WHERE day >= DATE '2020-03-01'

        GROUP BY month
        ORDER BY month;
    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/monthly_aar_entries_from_mar_2020.json",
        JSON.stringify(monthly_aar_entries_from_mar_2020)
    );

    //entire history of weekday monthly otp subway since 01/2015

    const monthly_weekday_subway_otp_rate_from_jan_2015 = {};

    for (const subway_line of ["1", "2", "3", "4", "5", "6", "7", "S 42nd", "GS", "A", "B", "C", "D", "E", "F", "G", "J", "JZ", "L", "M", "N", "Q", "R", "S Fkln", "FS", "S Rock", "H"]) {
        monthly_weekday_subway_otp_rate_from_jan_2015[subway_line] = await query(`
            SELECT
                strftime(month, '%Y-%m') AS month,
                num_on_time_trips AS num_on_time_trips,
                num_sched_trips AS num_sched_trips,
                terminal_on_time_performance AS otp_rate
            FROM mta_subway_otp

            WHERE line = '${subway_line}'
                AND day_type = 1
                AND month >= DATE '2015-01-01'

            ORDER BY month;
        `, mta_api_conn);

        fs.writeFileSync(
            `src/json/monthly_weekday_subway_otp_rate_from_jan_2015.json`,
            JSON.stringify(monthly_weekday_subway_otp_rate_from_jan_2015)
        )
    }

    //entire history of weekend monthly otp subway since 01/2015

    const monthly_weekend_subway_otp_rate_from_jan_2015 = {};

    for (const subway_line of ["1", "2", "3", "4", "5", "6", "7", "S 42nd", "GS", "A", "B", "C", "D", "E", "F", "G", "J", "JZ", "L", "M", "N", "Q", "R", "S Fkln", "FS", "S Rock", "H"]) {
        monthly_weekend_subway_otp_rate_from_jan_2015[subway_line] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                num_on_time_trips AS num_on_time_trips,
                num_sched_trips AS num_sched_trips,
                terminal_on_time_performance AS otp_rate
            FROM mta_subway_otp

            WHERE line = '${subway_line}'
                AND day_type = 2
                AND month >= DATE '2015-01-01'

            ORDER BY month;
        `, mta_api_conn);

        fs.writeFileSync(
            `src/json/monthly_weekend_subway_otp_rate_from_jan_2015.json`,
            JSON.stringify(monthly_weekend_subway_otp_rate_from_jan_2015)
        )
    }

    //BUS DATA, LIST OF LINES BELOW
    const bus_lines = [
        "B1",
        "B100",
        "B102",
        "B103",
        "B11",
        "B12",
        "B13",
        "B14",
        "B15",
        "B16",
        "B17",
        "B2",
        "B20",
        "B24",
        "B25",
        "B26",
        "B3",
        "B31",
        "B32",
        "B35",
        "B36",
        "B37",
        "B38",
        "B39",
        "B4",
        "B41",
        "B42",
        "B43",
        "B44",
        "B44+",
        "B45",
        "B46",
        "B46+",
        "B47",
        "B48",
        "B49",
        "B52",
        "B54",
        "B57",
        "B6",
        "B60",
        "B61",
        "B62",
        "B63",
        "B64",
        "B65",
        "B67",
        "B68",
        "B69",
        "B7",
        "B70",
        "B74",
        "B8",
        "B82",
        "B82+",
        "B83",
        "B84",
        "B9",
        "BM1",
        "BM2",
        "BM3",
        "BM4",
        "BM5",
        "BX1",
        "BX10",
        "BX11",
        "BX12",
        "BX12+",
        "BX13",
        "BX15",
        "BX16",
        "BX17",
        "BX18",
        "BX18A",
        "BX18B",
        "BX19",
        "BX2",
        "BX20",
        "BX21",
        "BX22",
        "BX23",
        "BX24",
        "BX25",
        "BX26",
        "BX27",
        "BX28",
        "BX29",
        "BX3",
        "BX30",
        "BX31",
        "BX32",
        "BX33",
        "BX34",
        "BX35",
        "BX36",
        "BX38",
        "BX39",
        "BX4",
        "BX40",
        "BX41",
        "BX41+",
        "BX42",
        "BX46",
        "BX4A",
        "BX5",
        "BX6",
        "BX6+",
        "BX7",
        "BX8",
        "BX9",
        "BXM1",
        "BXM10",
        "BXM11",
        "BXM18",
        "BXM2",
        "BXM3",
        "BXM4",
        "BXM6",
        "BXM7",
        "BXM8",
        "BXM9",
        "M1",
        "M10",
        "M100",
        "M101",
        "M102",
        "M103",
        "M104",
        "M106",
        "M11",
        "M116",
        "M12",
        "M125",
        "M14A",
        "M14A+",
        "M14D",
        "M14D+",
        "M15",
        "M15+",
        "M2",
        "M20",
        "M21",
        "M22",
        "M23",
        "M23+",
        "M3",
        "M31",
        "M34+",
        "M34A+",
        "M35",
        "M4",
        "M42",
        "M5",
        "M50",
        "M55",
        "M57",
        "M60+",
        "M66",
        "M7",
        "M72",
        "M79",
        "M79+",
        "M8",
        "M86",
        "M86+",
        "M9",
        "M96",
        "M98",
        "Q1",
        "Q10",
        "Q100",
        "Q101",
        "Q102",
        "Q103",
        "Q104",
        "Q11",
        "Q110",
        "Q111",
        "Q112",
        "Q113",
        "Q114",
        "Q115",
        "Q12",
        "Q13",
        "Q14",
        "Q15",
        "Q15A",
        "Q16",
        "Q17",
        "Q18",
        "Q19",
        "Q2",
        "Q20",
        "Q20A",
        "Q20B",
        "Q21",
        "Q22",
        "Q23",
        "Q24",
        "Q25",
        "Q26",
        "Q27",
        "Q28",
        "Q29",
        "Q3",
        "Q30",
        "Q31",
        "Q32",
        "Q33",
        "Q34",
        "Q35",
        "Q36",
        "Q37",
        "Q38",
        "Q39",
        "Q4",
        "Q40",
        "Q41",
        "Q42",
        "Q43",
        "Q44",
        "Q44+",
        "Q45",
        "Q46",
        "Q47",
        "Q48",
        "Q49",
        "Q5",
        "Q50",
        "Q51",
        "Q52",
        "Q52+",
        "Q53",
        "Q53+",
        "Q54",
        "Q55",
        "Q56",
        "Q58",
        "Q59",
        "Q6",
        "Q60",
        "Q61",
        "Q63",
        "Q64",
        "Q65",
        "Q66",
        "Q67",
        "Q69",
        "Q7",
        "Q70",
        "Q70+",
        "Q72",
        "Q74",
        "Q75",
        "Q76",
        "Q77",
        "Q8",
        "Q80",
        "Q82",
        "Q83",
        "Q84",
        "Q85",
        "Q86",
        "Q87",
        "Q88",
        "Q89",
        "Q9",
        "Q90",
        "Q98",
        "QM1",
        "QM10",
        "QM11",
        "QM12",
        "QM15",
        "QM16",
        "QM17",
        "QM18",
        "QM2",
        "QM20",
        "QM21",
        "QM24",
        "QM25",
        "QM3",
        "QM31",
        "QM32",
        "QM34",
        "QM35",
        "QM36",
        "QM4",
        "QM40",
        "QM42",
        "QM44",
        "QM5",
        "QM6",
        "QM63",
        "QM64",
        "QM65",
        "QM68",
        "QM7",
        "QM8",
        "S40",
        "S42",
        "S44",
        "S46",
        "S48",
        "S51",
        "S52",
        "S53",
        "S54",
        "S55",
        "S56",
        "S57",
        "S59",
        "S61",
        "S62",
        "S66",
        "S74",
        "S76",
        "S78",
        "S79+",
        "S81",
        "S84",
        "S86",
        "S89",
        "S90",
        "S91",
        "S92",
        "S93",
        "S94",
        "S96",
        "S98",
        "SIM1",
        "SIM10",
        "SIM11",
        "SIM15",
        "SIM1C",
        "SIM2",
        "SIM22",
        "SIM23",
        "SIM24",
        "SIM25",
        "SIM26",
        "SIM3",
        "SIM30",
        "SIM31",
        "SIM32",
        "SIM33",
        "SIM33C",
        "SIM34",
        "SIM35",
        "SIM3C",
        "SIM4",
        "SIM4C",
        "SIM4X",
        "SIM5",
        "SIM5X",
        "SIM6",
        "SIM6X",
        "SIM7",
        "SIM8",
        "SIM8X",
        "SIM9",
        "X1",
        "X10",
        "X10B",
        "X11",
        "X12",
        "X14",
        "X15",
        "X17",
        "X17A",
        "X17J",
        "X19",
        "X2",
        "X21",
        "X22",
        "X22A",
        "X27",
        "X28",
        "X3",
        "X30",
        "X31",
        "X37",
        "X38",
        "X4",
        "X42",
        "X5",
        "X63",
        "X64",
        "X68",
        "X7",
        "X8",
        "X9"
    ]

    //entire history of weekend monthly bus speeds since 01/2015

    const monthly_weekday_bus_speeds_from_jan_2015 = {};

    for (const bus_line of bus_lines) {
        monthly_weekday_bus_speeds_from_jan_2015[bus_line] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                SUM(total_operating_time) AS total_operating_time,
                SUM(total_mileage) AS total_mileage,
                (SUM(total_mileage) / SUM(total_operating_time)) AS average_speed,
            FROM mta_bus_speeds

            WHERE route_id = '${bus_line}'
                AND day_type = 1
                AND month >= DATE '2015-01-01'

            GROUP BY month,
            ORDER BY month;
        `, mta_api_conn);

        fs.writeFileSync(
            `src/json/monthly_weekday_bus_speeds_from_jan_2015.json`,
            JSON.stringify(monthly_weekday_bus_speeds_from_jan_2015)
        )
    }

    //entire history of weekend monthly bus speeds since 01/2015
    const monthly_weekend_bus_speeds_from_jan_2015 = {};

    for (const bus_line of bus_lines) {
        monthly_weekend_bus_speeds_from_jan_2015[bus_line] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                SUM(total_operating_time) AS total_operating_time,
                SUM(total_mileage) AS total_mileage,
                (SUM(total_mileage) / SUM(total_operating_time)) AS average_speed,
            FROM mta_bus_speeds

            WHERE route_id = '${bus_line}'
                AND day_type = 2
                AND month >= DATE '2015-01-01'

            GROUP BY month,
            ORDER BY month;
        `, mta_api_conn);

        fs.writeFileSync(
            `src/json/monthly_weekend_bus_speeds_from_jan_2015.json`,
            JSON.stringify(monthly_weekend_bus_speeds_from_jan_2015)
        )
    }

    //LIST OF BUS LINES FOR OTP
    const bus_lines_otp = [
        "B1",
        "B100",
        "B103",
        "B11",
        "B12",
        "B13",
        "B14",
        "B15",
        "B16",
        "B17",
        "B2",
        "B20",
        "B24",
        "B25",
        "B26",
        "B3",
        "B31",
        "B32",
        "B35",
        "B36",
        "B37",
        "B38",
        "B39",
        "B4",
        "B41",
        "B42",
        "B43",
        "B44",
        "B44+",
        "B45",
        "B46",
        "B46+",
        "B47",
        "B48",
        "B49",
        "B52",
        "B54",
        "B57",
        "B6",
        "B60",
        "B61",
        "B62",
        "B63",
        "B64",
        "B65",
        "B67",
        "B68",
        "B69",
        "B7",
        "B70",
        "B74",
        "B8",
        "B82",
        "B82+",
        "B83",
        "B84",
        "B9",
        "BM1",
        "BM2",
        "BM3",
        "BM4",
        "BM5",
        "BX1",
        "BX10",
        "BX11",
        "BX12",
        "BX12+",
        "BX13",
        "BX15",
        "BX16",
        "BX17",
        "BX18",
        "BX18A",
        "BX18B",
        "BX19",
        "BX2",
        "BX20",
        "BX21",
        "BX22",
        "BX23",
        "BX24",
        "BX25",
        "BX26",
        "BX27",
        "BX28",
        "BX29",
        "BX3",
        "BX30",
        "BX31",
        "BX32",
        "BX33",
        "BX34",
        "BX35",
        "BX36",
        "BX38",
        "BX39",
        "BX4",
        "BX40",
        "BX41",
        "BX41+",
        "BX42",
        "BX46",
        "BX4A",
        "BX5",
        "BX6",
        "BX6+",
        "BX7",
        "BX8",
        "BX9",
        "BXM1",
        "BXM10",
        "BXM11",
        "BXM18",
        "BXM2",
        "BXM3",
        "BXM4",
        "BXM6",
        "BXM7",
        "BXM8",
        "BXM9",
        "M1",
        "M10",
        "M100",
        "M101",
        "M102",
        "M103",
        "M104",
        "M106",
        "M11",
        "M116",
        "M12",
        "M125",
        "M14A",
        "M14A+",
        "M14D",
        "M14D+",
        "M15",
        "M15+",
        "M2",
        "M20",
        "M21",
        "M22",
        "M23+",
        "M3",
        "M31",
        "M34+",
        "M34A+",
        "M35",
        "M4",
        "M42",
        "M5",
        "M50",
        "M55",
        "M57",
        "M60+",
        "M66",
        "M7",
        "M72",
        "M79+",
        "M8",
        "M86+",
        "M9",
        "M96",
        "M98",
        "Q1",
        "Q10",
        "Q100",
        "Q101",
        "Q102",
        "Q103",
        "Q104",
        "Q11",
        "Q110",
        "Q111",
        "Q112",
        "Q113",
        "Q114",
        "Q115",
        "Q12",
        "Q13",
        "Q14",
        "Q15",
        "Q15A",
        "Q16",
        "Q17",
        "Q18",
        "Q19",
        "Q2",
        "Q20",
        "Q20A",
        "Q20B",
        "Q21",
        "Q22",
        "Q23",
        "Q24",
        "Q25",
        "Q26",
        "Q27",
        "Q28",
        "Q29",
        "Q3",
        "Q30",
        "Q31",
        "Q32",
        "Q33",
        "Q34",
        "Q35",
        "Q36",
        "Q37",
        "Q38",
        "Q39",
        "Q4",
        "Q40",
        "Q41",
        "Q42",
        "Q43",
        "Q44+",
        "Q45",
        "Q46",
        "Q47",
        "Q48",
        "Q49",
        "Q5",
        "Q50",
        "Q51",
        "Q52",
        "Q52+",
        "Q53",
        "Q53+",
        "Q54",
        "Q55",
        "Q56",
        "Q58",
        "Q59",
        "Q6",
        "Q60",
        "Q61",
        "Q63",
        "Q64",
        "Q65",
        "Q66",
        "Q67",
        "Q69",
        "Q7",
        "Q70+",
        "Q72",
        "Q74",
        "Q75",
        "Q76",
        "Q77",
        "Q8",
        "Q80",
        "Q82",
        "Q83",
        "Q84",
        "Q85",
        "Q86",
        "Q87",
        "Q88",
        "Q89",
        "Q9",
        "Q90",
        "Q98",
        "QM1",
        "QM10",
        "QM11",
        "QM12",
        "QM15",
        "QM16",
        "QM17",
        "QM18",
        "QM2",
        "QM20",
        "QM21",
        "QM24",
        "QM25",
        "QM3",
        "QM31",
        "QM32",
        "QM34",
        "QM35",
        "QM36",
        "QM4",
        "QM40",
        "QM42",
        "QM44",
        "QM5",
        "QM6",
        "QM63",
        "QM64",
        "QM65",
        "QM68",
        "QM7",
        "QM8",
        "S40",
        "S42",
        "S44",
        "S46",
        "S48",
        "S51",
        "S52",
        "S53",
        "S54",
        "S55",
        "S56",
        "S57",
        "S59",
        "S61",
        "S62",
        "S66",
        "S74",
        "S76",
        "S78",
        "S79+",
        "S81",
        "S84",
        "S86",
        "S89",
        "S90",
        "S91",
        "S92",
        "S93",
        "S94",
        "S96",
        "S98",
        "SBS12",
        "SIM1",
        "SIM10",
        "SIM11",
        "SIM15",
        "SIM1C",
        "SIM2",
        "SIM22",
        "SIM23",
        "SIM24",
        "SIM25",
        "SIM26",
        "SIM3",
        "SIM30",
        "SIM31",
        "SIM32",
        "SIM33",
        "SIM33C",
        "SIM34",
        "SIM35",
        "SIM3C",
        "SIM4",
        "SIM4C",
        "SIM4X",
        "SIM5",
        "SIM5X",
        "SIM6",
        "SIM6X",
        "SIM7",
        "SIM8",
        "SIM8X",
        "SIM9",
        "T117",
        "T323",
        "T403",
        "T430",
        "T464",
        "X1",
        "X10",
        "X10B",
        "X11",
        "X12",
        "X14",
        "X15",
        "X17",
        "X17A",
        "X17J",
        "X19",
        "X2",
        "X21",
        "X22",
        "X22A",
        "X27",
        "X28",
        "X3",
        "X30",
        "X31",
        "X37",
        "X38",
        "X4",
        "X42",
        "X5",
        "X63",
        "X64",
        "X68",
        "X7",
        "X8",
        "X9",
    ]

    //entire history of peak monthly bus otp since 08/2017

    const monthly_peak_bus_otp_from_aug_2017 = {};

        for (const bus_line of bus_lines_otp) {
        monthly_peak_bus_otp_from_aug_2017[bus_line] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                number_of_customers AS number_of_customers,
                additional_bus_stop_time AS additional_bus_stop_time,
                additional_travel_time AS additional_travel_time,
                customer_journey_time AS customer_journey_time,
            FROM mta_bus_otp

            WHERE route_id = '${bus_line}'
                AND period = 'Peak'
                AND month >= DATE '2017-07-01'

            ORDER BY month;
        `, mta_api_conn);

        fs.writeFileSync(
            `src/json/monthly_peak_bus_otp_from_aug_2017.json`,
            JSON.stringify(monthly_peak_bus_otp_from_aug_2017)
        )
    }

    //entire history of peak monthly bus otp since 08/2017

    const monthly_offpeak_bus_otp_from_aug_2017 = {};

        for (const bus_line of bus_lines_otp) {
        monthly_offpeak_bus_otp_from_aug_2017[bus_line] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                number_of_customers AS number_of_customers,
                additional_bus_stop_time AS additional_bus_stop_time,
                additional_travel_time AS additional_travel_time,
                customer_journey_time AS customer_journey_time,
            FROM mta_bus_otp

            WHERE route_id = '${bus_line}'
                AND period = 'Off-Peak'
                AND month >= DATE '2017-07-01'

            ORDER BY month;
        `, mta_api_conn);

        fs.writeFileSync(
            `src/json/monthly_offpeak_bus_otp_from_aug_2017.json`,
            JSON.stringify(monthly_offpeak_bus_otp_from_aug_2017)
        )
    }

    const path_stations = [
        "Christopher Street",
        "9th Street",
        "14th Street",
        "23rd Street",
        "33rd Street",
        "WTC",
        "Newark",
        "Harrison",
        "Journal Square",
        "Grove Street",
        "Exchange Place",
        "Newport",
        "Hoboken",
        "Systemwide"
    ]
    
    //entire history of path ridership since 01/2013

    const monthly_weekday_path_ridership_from_jan_2013 = {};

        for (const path_station of path_stations) {
        monthly_weekday_path_ridership_from_jan_2013[path_station] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                SUM("avg weekday") AS count,
            FROM read_parquet(
                'path_ridership/database/path-ridership-cleaned-monthly.parquet'
            )

            WHERE station = '${path_station}'
                AND month >= DATE '2013-01-01'

            GROUP BY month
            ORDER BY month;
        `, path_monthly_conn);

        fs.writeFileSync(
            `src/json/monthly_weekday_path_ridership_from_jan_2013.json`,
            JSON.stringify(
                monthly_weekday_path_ridership_from_jan_2013,
                (_, value) => typeof value === "bigint" ? Number(value) : value
            )        
        )
    }

    const monthly_sat_path_ridership_from_jan_2013 = {};

        for (const path_station of path_stations) {
        monthly_sat_path_ridership_from_jan_2013[path_station] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                SUM("avg sat") AS count,
            FROM read_parquet(
                'path_ridership/database/path-ridership-cleaned-monthly.parquet'
            )

            WHERE station = '${path_station}'
                AND month >= DATE '2013-01-01'

            GROUP BY month
            ORDER BY month;
        `, path_monthly_conn);

        fs.writeFileSync(
            `src/json/monthly_sat_path_ridership_from_jan_2013.json`,
            JSON.stringify(
                monthly_sat_path_ridership_from_jan_2013,
                (_, value) => typeof value === "bigint" ? Number(value) : value
            )        
        )
    }

    const monthly_sun_path_ridership_from_jan_2013 = {};

        for (const path_station of path_stations) {
        monthly_sun_path_ridership_from_jan_2013[path_station] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                SUM("avg sun") AS count,
            FROM read_parquet(
                'path_ridership/database/path-ridership-cleaned-monthly.parquet'
            )

            WHERE station = '${path_station}'
                AND month >= DATE '2013-01-01'

            GROUP BY month
            ORDER BY month;
        `, path_monthly_conn);

        fs.writeFileSync(
            `src/json/monthly_sun_path_ridership_from_jan_2013.json`,
            JSON.stringify(
                monthly_sun_path_ridership_from_jan_2013,
                (_, value) => typeof value === "bigint" ? Number(value) : value
            )        
        )
    }

    const monthly_holiday_path_ridership_from_jan_2013 = {};

        for (const path_station of path_stations) {
        monthly_holiday_path_ridership_from_jan_2013[path_station] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                SUM("avg holiday") AS count,
            FROM read_parquet(
                'path_ridership/database/path-ridership-cleaned-monthly.parquet'
            )

            WHERE station = '${path_station}'
                AND month >= DATE '2013-01-01'

            GROUP BY month
            ORDER BY month;
        `, path_monthly_conn);

        fs.writeFileSync(
            `src/json/monthly_holiday_path_ridership_from_jan_2013.json`,
            JSON.stringify(
                monthly_holiday_path_ridership_from_jan_2013,
                (_, value) => typeof value === "bigint" ? Number(value) : value
            )        
        )
    }

    const monthly_total_path_ridership_from_jan_2013 = {};

        for (const path_station of path_stations) {
        monthly_total_path_ridership_from_jan_2013[path_station] = await query (`
            SELECT
                strftime(month, '%Y-%m') AS month,
                SUM("total") AS count,
            FROM read_parquet(
                'path_ridership/database/path-ridership-cleaned-monthly.parquet'
            )

            WHERE station = '${path_station}'
                AND month >= DATE '2013-01-01'

            GROUP BY month
            ORDER BY month;
        `, path_monthly_conn);

        fs.writeFileSync(
            `src/json/monthly_total_path_ridership_from_jan_2013.json`,
            JSON.stringify(
                monthly_total_path_ridership_from_jan_2013,
                (_, value) => typeof value === "bigint" ? Number(value) : value
            )        
        )
    }


    const panynj_crossings = [
        "Bayonne Bridge",
        "George Washington Bridge",
        "Goethals Bridge",
        "Holland Tunnel",
        "Lincoln Tunnel",
        "Outerbridge Crossing",
        "Systemwide"
    ]

    //entire history of panynj crossings since 01/2011

    const panynj_vehicle_types = [
        "Automobiles",
        "Buses",
        "Trucks",
        "Total Vehicles"
    ];

    for (const panynj_vehicle_type of panynj_vehicle_types) {

        const monthly_panynj_crossings_from_jan_2011 = {};

        for (const panynj_crossing of panynj_crossings) {

            monthly_panynj_crossings_from_jan_2011[panynj_crossing] =
                await query(`
                    SELECT
                        STRFTIME(
                            MAKE_DATE(
                                "Year",
                                MONTH(STRPTIME("Month", '%b')),
                                1
                            ),
                            '%Y-%m'
                        ) AS month,
                        SUM("count") AS count
                    FROM read_parquet(
                        'panynj_crossings/database/traffic.parquet'
                    )
                    WHERE "Crossing" = '${panynj_crossing}'
                        AND "Type" = '${panynj_vehicle_type}'
                        AND MAKE_DATE(
                            "Year",
                            MONTH(STRPTIME("Month", '%b')),
                            1
                        ) >= DATE '2011-01-01'
                    GROUP BY "Year", "Month"
                    ORDER BY month;
                `, panynj_monthly_conn);
        }

        const filename = {
            "Automobiles": "monthly_automo_panynj_crossings_from_jan_2011.json",
            "Buses": "monthly_buses_panynj_crossings_from_jan_2011.json",
            "Trucks": "monthly_trucks_panynj_crossings_from_jan_2011.json",
            "Total Vehicles": "monthly_total_vehicles_panynj_crossings_from_jan_2011.json"
        }[panynj_vehicle_type];

        fs.writeFileSync(
            `src/json/${filename}`,
            JSON.stringify(
                monthly_panynj_crossings_from_jan_2011,
                (_, value) => typeof value === "bigint" ? Number(value) : value
            )
        );
    }

    //entire history of njt ridership since 01/2002
    
    const njt_agencies = [
        "Bus Ridership",
        "Commuter Rail Ridership",
        "Light Rail Ridership",
        "AccessLink Ridership"
    ]

    const monthly_njt_ridership_from_jan_2002 = {};

    for (const njt_agency of njt_agencies) {

        const rows = await query(`
            SELECT
                STRFTIME(CAST("Date" AS DATE), '%Y-%m') AS month,
                "${njt_agency}" AS count
            FROM read_csv('njt_data/Cleaned_NJT_Ridership.csv')
            WHERE CAST("Date" AS DATE) >= DATE '2002-01-01'
            ORDER BY month;
        `, njt_monthly_conn);

        monthly_njt_ridership_from_jan_2002[njt_agency] = rows;
    }

    fs.writeFileSync(
        "src/json/monthly_njt_ridership_from_jan_2002.json",
        JSON.stringify(
            monthly_njt_ridership_from_jan_2002,
            (_, value) => typeof value === "bigint" ? Number(value) : value
        )
    );




    //past 7 days of cbd entries
    const last7d_entries = await query(`
        SELECT
            strftime(toll_date, '%Y-%m-%d') AS date,
            SUM(crz_entries) AS count

        FROM cbd_entries

        WHERE DATE(toll_date) >= (
            SELECT MAX(DATE(toll_date)) FROM cbd_entries
            ) - INTERVAL 6 DAY

        GROUP BY date
        ORDER BY date;
    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/last_7_days_cbd.json",
        JSON.stringify(last7d_entries)
    );

    //past 7 days of bridge & tunnel crossings
    const last_7d_bridge_tunnel = await query(`
        
        SELECT 
            strftime(DATE(date), '%Y-%m-%d') AS date,
            SUM(count) AS count
            
        FROM mta_overall_ridership_traffic

        WHERE mode = 'BT'
        AND DATE(date) >= (
            SELECT MAX(DATE(date)) 
            FROM mta_overall_ridership_traffic    
        ) - INTERVAL 6 DAY
            
        GROUP BY DATE(date)
        ORDER BY DATE(date)

    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/last_7_days_bridge_tunnel.json",
        JSON.stringify(last_7d_bridge_tunnel)
    );

    //monthly record of cbd entries
    const monthly_entries = await query(`
        WITH max_date AS (
            SELECT MAX(CAST(toll_date AS DATE)) AS max_d
            FROM cbd_entries
        ),

        cutoff AS (
            SELECT date_trunc('month', max_d) AS cutoff_date
            FROM max_date
        )

        SELECT
            strftime(toll_date, '%Y-%m') AS month,
            SUM(crz_entries) AS count

        FROM cbd_entries
        WHERE CAST(toll_date AS DATE) >= DATE '2025-01-01'
        AND CAST(toll_date AS DATE) < (SELECT cutoff_date FROM cutoff)
        
        GROUP BY month
        ORDER BY month;
    `, mta_api_conn);
    
    fs.writeFileSync(
        "src/json/monthly_cbd.json",
        JSON.stringify(monthly_entries)
    );

    const last_7d_overall = await query(`
    
        SELECT 
            strftime(DATE(date), '%Y-%m-%d') AS date,
            mode,
            SUM(count) as count
        
        FROM mta_overall_ridership_traffic

        WHERE DATE(date) >= (
            SELECT MAX(DATE(date)) FROM mta_overall_ridership_traffic    
            ) - INTERVAL 6 DAY
            --no AAR: sayj-mze2's AAR is scheduled trips, and the paratransit datasets (AAR_PARATRANSIT)
            --are published monthly, so there is no last-7-days AAR ridership
            AND mode <> 'AAR'
        
        GROUP BY DATE(date), mode
        ORDER BY DATE(date), mode
    `, mta_api_conn);

    fs.writeFileSync(
        "src/json/last_7_days_overall.json",
        JSON.stringify(last_7d_overall)
    );

}

build();

//old MTA entries
async function export_mta_old_ridership(mode, filename) {
    const monthly_entries = await query(`
        SELECT
            strftime(month, '%Y-%m') AS month,
            SUM(ridership) AS count

        FROM mta_overall_ridership_traffic_old

        WHERE agency LIKE '%${mode}%'
            AND CAST(month AS DATE) < DATE '2020-03-01'

        GROUP BY month
        ORDER BY month;
        `, mta_api_conn);

    fs.writeFileSync(
        `src/json/${filename}.json`,
        JSON.stringify(monthly_entries)
    );

}


await export_mta_old_ridership(
    "Subway",
    "monthly_subway_entries_to_mar_2020_old"
);

await export_mta_old_ridership(
    "LIRR",
    "monthly_lirr_entries_to_mar_2020_old"
);

await export_mta_old_ridership(
    "MNR",
    "monthly_mnr_entries_to_mar_2020_old"
);

await export_mta_old_ridership(
    "SIR",
    "monthly_sir_entries_to_mar_2020_old"
);

await export_mta_old_ridership(
    "Bus",
    "monthly_bus_entries_to_mar_2020_old"
);

//AAR up to 03/2020: from the paratransit datasets ("ridership", from Oct 2016), NOT
//mta_overall_ridership_traffic_old, so old + new are the same measure: see AAR_PARATRANSIT
const monthly_aar_entries_to_mar_2020 = await query(`
    SELECT
        strftime(day, '%Y-%m') AS month,
        SUM(count) AS count

    FROM (${aar_paratransit_daily_sql()})

    WHERE day < DATE '2020-03-01'

    GROUP BY month
    ORDER BY month;
`, mta_api_conn);

fs.writeFileSync(
    "src/json/monthly_aar_entries_to_mar_2020_old.json",
    JSON.stringify(monthly_aar_entries_to_mar_2020)
);


//NEXT STEPS, HAVE WEB FRONT END WORK OUT THE JSON FILES TO MAKE GRAPHS IN BROWSER :)