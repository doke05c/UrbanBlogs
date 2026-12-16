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
//  PRE-2020 HOURLY DATA FOUND HERE: https://dev.socrata.com/foundry/data.ny.gov/t69i-h2me
//  Incorporation into JSON exports IS prepared in this section, flags if data is missing
//
//
//  Holidays are their own day type, so they are never counted as a weekday or a
//  weekend day. They are only written out if "holiday" is in a mode's day_types.
//  "overall" is every day of the month (weekdays, weekends AND holidays) averaged together.
//=====================================================================================
//=====================================================================================

//where the RPA JSONs go: in SSTRP_DATA, outside this repo, so the site build and run_updates.sh never pick them up
const RPA_YR_X_OUT_DIR = "/mnt/16E592CD114CDCBB/Users/david/Documents/SSTRP_DATA/rpa_yr_n_json";

//---- hourly ridership 2019 aggregator ----
//2019 is not in mta_overall_ridership_traffic (it starts 2020-03-01). This case builds 2019
//daily totals from the MTA hourly subway ridership (2017-2019) table instead.
//Fill in the table and column names to match how api_pull_test.py creates the table.
const HOURLY_2019_AGGREGATOR = {
    year: 2019,
    table: "mta_subway_hourly_ridership_2017_2019", //<- TODO: match api_pull_test.py
    timestamp_column: "transit_timestamp",          //<- TODO: match api_pull_test.py
    ridership_column: "ridership",                  //<- TODO: match api_pull_test.py
};

//one entry per sub-agency. mode = the value in mta_overall_ridership_traffic.mode
//use_hourly_2019_aggregator: when true, the year 2019 comes from HOURLY_2019_AGGREGATOR
//(OFF everywhere for now; turn it on for Subway once the hourly table exists)
const RPA_YR_X_MODES = [
    { mode: "Subway", label: "subway", years: [2019, 2024, 2025, 2026], day_types: ["weekday", "weekend", "overall"], use_hourly_2019_aggregator: false },
    { mode: "Bus",    label: "bus",    years: [2024, 2025, 2026],       day_types: ["weekday", "weekend", "overall"], use_hourly_2019_aggregator: false },
    { mode: "AAR",    label: "aar",    years: [2024, 2025, 2026],       day_types: ["weekday", "overall"],            use_hourly_2019_aggregator: false },
    { mode: "LIRR",   label: "lirr",   years: [2024, 2025, 2026],       day_types: ["weekday", "weekend", "overall"], use_hourly_2019_aggregator: false },
    { mode: "MNR",    label: "mnrr",   years: [2024, 2025, 2026],       day_types: ["weekday", "weekend", "overall"], use_hourly_2019_aggregator: false },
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

//SQL for one row per day: (day DATE, count). Comes from either the daily table or the hourly aggregator.
function rpa_daily_source_sql(mode_config, years, source) {
    const year_list = years.join(", ");
    if (source === "hourly_2019") {
        const h = HOURLY_2019_AGGREGATOR;
        return `
            SELECT
                CAST(${h.timestamp_column} AS DATE) AS day,
                SUM(${h.ridership_column}) AS count
            FROM ${h.table}
            WHERE year(CAST(${h.timestamp_column} AS DATE)) IN (${year_list})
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

//the function from step 6: one mode config in, one JSON out
async function export_rpa_yr_x_ridership(mode_config) {
    const use_hourly = mode_config.use_hourly_2019_aggregator && mode_config.years.includes(HOURLY_2019_AGGREGATOR.year);

    if (use_hourly && !(await rpa_table_exists(HOURLY_2019_AGGREGATOR.table))) {
        throw new Error(`${mode_config.label}: hourly 2019 aggregator is on, but table "${HOURLY_2019_AGGREGATOR.table}" is not in report_card.duckdb`);
    }

    const daily_years = mode_config.years.filter(y => !(use_hourly && y === HOURLY_2019_AGGREGATOR.year));
    const hourly_years = use_hourly ? [HOURLY_2019_AGGREGATOR.year] : [];

    const rows = [
        ...(await rpa_monthly_avg_by_day_type(mode_config, daily_years, "daily")),
        ...(await rpa_monthly_avg_by_day_type(mode_config, hourly_years, "hourly_2019")),
    ];

    //shape: { weekday: { "2024": [{month, count, num_days}, ...], ... }, weekend: {...} }
    const output = {
        mode: mode_config.mode,
        metric: "monthly average daily ridership",
        sources: {
            daily: "mta_overall_ridership_traffic",
            ...(use_hourly ? { [HOURLY_2019_AGGREGATOR.year]: HOURLY_2019_AGGREGATOR.table } : {}),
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

//--RPA_CP output: every RPA year-X JSON
async function build_rpa_cp() {
    for (const mode_config of RPA_YR_X_MODES) {
        await export_rpa_yr_x_ridership(mode_config);
    }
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

    //entire history of monthly aar entries since 03/2020
    const monthly_aar_entries_from_mar_2020 = await query(`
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

        WHERE mode = 'AAR'
            AND CAST(date AS DATE) >= DATE '2020-03-01'
            AND CAST(date AS DATE) < (SELECT cutoff_date FROM cutoff)
        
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

await export_mta_old_ridership(
    "AAR",
    "monthly_aar_entries_to_mar_2020_old"
);


//NEXT STEPS, HAVE WEB FRONT END WORK OUT THE JSON FILES TO MAKE GRAPHS IN BROWSER :)