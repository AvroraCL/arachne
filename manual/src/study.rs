// The public ledger contains usage receipts and grades only. Keep the historical
// cohort immutable when a later build is tested.
mod charts;
use serde_json::Value;
use std::collections::BTreeMap;

fn median(mut values: Vec<f64>) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    let n = values.len();
    Some((values[(n - 1) / 2] + values[n / 2]) / 2.0)
}

fn output(row: &Value) -> f64 {
    row["output_tokens"].as_u64().unwrap() as f64
}
fn total(row: &Value) -> f64 {
    row["input_tokens"].as_u64().unwrap() as f64 + output(row)
}

fn saving(pairs: &[(&Value, &Value)], measure: fn(&Value) -> f64) -> Option<f64> {
    let rates = pairs.iter().map(|(a, b)| {
        assert!(measure(b) > 0.);
        100. * (1. - measure(a) / measure(b))
    });
    median(rates.collect())
}

struct Task {
    id: String,
    name: &'static str,
    pairs: usize,
    passed: [usize; 2],
    savings: [Option<f64>; 2],
    seconds: [f64; 2],
    cost: [Option<f64>; 2],
}

fn tasks(en: bool) -> Vec<Task> {
    let data: Value = serde_json::from_str(include_str!("../study-20261204.json")).unwrap();
    let columns = data["request_columns"].as_array().unwrap();
    let mut rows = BTreeMap::new();
    for row in data["runs"].as_array().unwrap() {
        let id = row["id"].as_str().unwrap();
        assert!(rows.insert(id, row).is_none(), "Duplicate run {id}");
        for (i, key) in columns.iter().enumerate() {
            let sum: u64 = row["requests"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r[i].as_u64().unwrap())
                .sum();
            assert_eq!(row[key.as_str().unwrap()], sum, "{id} {key}");
        }
    }
    assert_eq!(rows.len(), 48);
    let mut result = Vec::new();
    for (i, (zh, eng)) in [
        ("定位图层", "Find layer"),
        ("局部改材质", "Edit material"),
        ("四改两留", "Shared material"),
        ("镜组返工", "Lens rework"),
        ("按规格建模", "Model to spec"),
        ("开放创作", "Open brief"),
    ]
    .iter()
    .enumerate()
    {
        let q = format!("Q{}", i + 1);
        let name = if en { eng } else { zh };
        let side = |s| {
            (1..=4)
                .map(|r| rows[format!("{q}-{r}-{s}").as_str()])
                .collect::<Vec<_>>()
        };
        let a = side('A');
        let b = side('B');
        let pass = |row: &Value| {
            row["passed"] == true && row["timeout"] == false && row["collateral"] == false
        };
        let valid = |row: &Value| pass(row) && row["pair_eligible"] == true;
        let pairs: Vec<_> = a
            .iter()
            .copied()
            .zip(b.iter().copied())
            .filter(|(a, b)| valid(a) && valid(b))
            .collect();
        let count = |runs: &[&Value]| runs.iter().filter(|r| pass(r)).count();
        let seconds = |runs: &[&Value]| {
            median(
                runs.iter()
                    .map(|r| r["seconds"].as_f64().unwrap())
                    .collect(),
            )
            .unwrap()
        };
        let cost = |runs: &[&Value]| {
            let n = count(runs);
            (n > 0).then(|| runs.iter().map(|r| output(r)).sum::<f64>() / n as f64)
        };
        result.push(Task {
            id: q,
            name,
            pairs: pairs.len(),
            passed: [count(&a), count(&b)],
            savings: [saving(&pairs, total), saving(&pairs, output)],
            seconds: [seconds(&a), seconds(&b)],
            cost: [cost(&a), cost(&b)],
        });
    }
    result
}

fn number(value: Option<f64>, unit: &str) -> String {
    value.map_or_else(|| "—".into(), |v| format!("{v:.1}{unit}"))
}

pub struct Figure {
    pub tag: &'static str,
    pub table: String,
    pub chart: String,
}

pub fn figures(en: bool) -> [Figure; 3] {
    let tasks = tasks(en);
    let mut paired = String::from(if en {
        "| Task | CLI | MCP | Pairs | Total saved | Output saved |"
    } else {
        "| 任务 | CLI | MCP | 有效对 | 总量节省 | 输出节省 |"
    });
    paired.push_str("\n|---|---:|---:|---:|---:|---:|");
    let mut costs = String::from(if en {
        "| Task | Seconds A / B | Output per pass A / B |"
    } else {
        "| 任务 | 用时（秒）A / B | 每次通过的输出量 A / B |"
    });
    costs.push_str("\n|---|---:|---:|");
    for row in &tasks {
        paired.push_str(&format!(
            "\n| {} {} | {}/4 | {}/4 | {} | {} | {} |",
            row.id,
            row.name,
            row.passed[0],
            row.passed[1],
            row.pairs,
            number(row.savings[0], "%"),
            number(row.savings[1], "%")
        ));
        costs.push_str(&format!(
            "\n| {} | {:.1} / {:.1} | {} / {} |",
            row.id,
            row.seconds[0],
            row.seconds[1],
            number(row.cost[0], ""),
            number(row.cost[1], "")
        ));
    }
    use charts::Metric::*;
    [
        Figure {
            tag: "paired",
            table: paired,
            chart: charts::compare(&tasks, en, [Savings, Passes]),
        },
        Figure {
            tag: "costs",
            table: costs,
            chart: charts::compare(&tasks, en, [Seconds, Cost]),
        },
        charts::retest(en),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn historical_results() {
        let [first, second, retest] = figures(true);
        let summary = first.table;
        let costs = second.table;
        assert!(retest.table.contains("4/4"));
        assert_eq!(retest.chart.matches("class=\"lost\"").count(), 2);
        assert!(first.chart.contains("-6.4%"));
        assert!(first.chart.contains("No eligible pair"));
        assert!(second.chart.contains("No pass"));
        assert!(summary.contains("Q2 Edit material | 4/4 | 4/4 | 3 | 68.8% | 79.9%"));
        assert!(summary.contains("Q3 Shared material | 4/4 | 4/4 | 4 | 19.0% | -6.4%"));
        assert!(summary.contains("Q4 Lens rework | 0/4 | 4/4 | 0 | — | —"));
        assert!(costs.contains("76.7 / 66.0 | — /"));
    }
}
