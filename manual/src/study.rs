// The public ledger contains usage receipts and grades only. Keep the historical
// cohort immutable when a later build is tested.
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

fn saving(pairs: &[(&Value, &Value)], measure: fn(&Value) -> f64) -> String {
    let rates = pairs.iter().map(|(a, b)| {
        assert!(measure(b) > 0.);
        100. * (1. - measure(a) / measure(b))
    });
    median(rates.collect()).map_or_else(|| "—".into(), |m| format!("{m:.1}%"))
}

pub fn tables(en: bool) -> (String, String) {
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
        let cost = |runs: &[&Value]| match count(runs) {
            0 => "—".into(),
            n => format!(
                "{:.1}",
                runs.iter().map(|r| output(r)).sum::<f64>() / n as f64
            ),
        };
        paired.push_str(&format!(
            "\n| {q} {name} | {}/4 | {}/4 | {} | {} | {} |",
            count(&a),
            count(&b),
            pairs.len(),
            saving(&pairs, total),
            saving(&pairs, output)
        ));
        costs.push_str(&format!(
            "\n| {q} | {:.1} / {:.1} | {} / {} |",
            seconds(&a),
            seconds(&b),
            cost(&a),
            cost(&b)
        ));
    }
    (paired, costs)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn historical_results() {
        let (summary, costs) = tables(true);
        assert!(summary.contains("Q2 Edit material | 4/4 | 4/4 | 3 | 68.8% | 79.9%"));
        assert!(summary.contains("Q3 Shared material | 4/4 | 4/4 | 4 | 19.0% | -6.4%"));
        assert!(summary.contains("Q4 Lens rework | 0/4 | 4/4 | 0 | — | —"));
        assert!(costs.contains("76.7 / 66.0 | — /"));
    }
}
