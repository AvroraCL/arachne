use super::{number, Figure, Task};
use serde_json::Value;
use std::fmt::Write;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Metric {
    Savings,
    Passes,
    Seconds,
    Cost,
}
use Metric::*;

// Each panel uses one scale across all six tasks. Leave space to the left
// of zero for a negative saving, and show missing measurements explicitly.
fn panel(tasks: &[Task], en: bool, metric: Metric) -> String {
    let t = |zh: &'static str, eng: &'static str| if en { eng } else { zh };
    let (kind, max, unit) = match metric {
        Savings => ("savings", 100., "%"),
        Passes => ("passes", 4., ""),
        Seconds => ("duration", 300., "s"),
        Cost => ("cost", 10000., ""),
    };
    let keys = if metric == Savings {
        [
            t("总 Token", "Total tokens"),
            t("输出 Token", "Output tokens"),
        ]
    } else {
        ["Arachne CLI", "Blender MCP"]
    };
    let mut html = format!(
        r#"<div class="plot {kind}"><div class="legend"><span>{}</span><span>{}</span></div>"#,
        keys[0], keys[1]
    );
    html.push_str(r#"<div class="axis" aria-hidden="true"><div>"#);
    for i in 0..=4 {
        let tick = i as f64 * max / 4.;
        write!(html, r#"<span>{tick:.0}{unit}</span>"#).unwrap();
    }
    html.push_str("</div></div>");
    for task in tasks {
        let values = match metric {
            Savings => task.savings,
            Passes => task.passed.map(|x| Some(x as f64)),
            Seconds => task.seconds.map(Some),
            Cost => task.cost,
        };
        write!(
            html,
            r#"<div class="plot-row"><div class="qname"><small>{}</small>{}"#,
            task.id, task.name
        )
        .unwrap();
        if metric == Savings {
            write!(html, "<em>{} {}</em>", task.pairs, t("有效对", "pairs")).unwrap();
        }
        html.push_str("</div>");
        if values == [None, None] {
            write!(
                html,
                r#"<div class="unpaired">{} · CLI {}/4</div>"#,
                t("无有效配对", "No eligible pair"),
                task.passed[0]
            )
            .unwrap();
        } else {
            html.push_str(r#"<div class="series">"#);
            for (key, value) in keys.iter().zip(values) {
                let Some(v) = value else {
                    write!(html,r#"<div class="bar-line"><span class="sr-only">{key}</span><span class="no-pass">{}</span></div>"#,t("未通过","No pass")).unwrap();
                    continue;
                };
                let width = v.abs() * 100. / max;
                assert!(width <= 100. && (v >= 0. || metric == Savings && width <= 10.));
                let label = if metric == Passes {
                    format!("{v:.0}/4")
                } else {
                    number(value, unit)
                };
                let class = if v < 0. { " negative" } else { "" };
                write!(html,r#"<div class="bar-line{class}"><span class="sr-only">{key}</span><div class="track"><i style="width:{width:.3}%"></i></div><b>{label}</b></div>"#).unwrap();
            }
            html.push_str("</div>");
        }
        html.push_str("</div>");
    }
    html.push_str("</div>");
    html
}

pub(super) fn compare(tasks: &[Task], en: bool, metrics: [Metric; 2]) -> String {
    let (id, labels) = if metrics[0] == Savings {
        (
            "results",
            if en {
                ["Token savings", "Pass counts"]
            } else {
                ["Token 节省率", "通过次数"]
            },
        )
    } else {
        (
            "resources",
            if en {
                ["Median time", "Output tokens per pass"]
            } else {
                ["用时中位数", "每次通过的输出 Token"]
            },
        )
    };
    format!(
        r#"<figure class="study-chart">
    <input type="radio" class="sr-only" name="{id}" id="{id}-1" checked><input type="radio" class="sr-only" name="{id}" id="{id}-2">
    <div class="chart-switch"><label for="{id}-1">{}</label><label for="{id}-2">{}</label></div>
    {}{}</figure>"#,
        labels[0],
        labels[1],
        panel(tasks, en, metrics[0]),
        panel(tasks, en, metrics[1])
    )
}

pub(super) fn retest(en: bool) -> Figure {
    let t = |zh: &'static str, eng: &'static str| if en { eng } else { zh };
    let data: Value = serde_json::from_str(include_str!("../../q4-20261213.json")).unwrap();
    let runs = data["runs"].as_array().unwrap();
    let mut table = t("| 输入与操作 | 结果 |", "| Input | Result |").to_owned();
    table.push_str("\n|---|---|");
    let mut chart = String::from(r#"<figure class="study-chart checks">"#);
    for (id, flag, name) in [
        ("A", " `--archive`", t("直接编辑完整 ZIP", "Edit full ZIP")),
        (
            "registered",
            " `--project`",
            t("打开工程后另存", "Open and save a copy"),
        ),
        (
            "source",
            " `--file`",
            t("仅从源稿重建", "Rebuild from source"),
        ),
        (
            "old",
            "",
            t("旧版失败样本 Q4-1-A", "Original failure Q4-1-A"),
        ),
    ] {
        let passed: Vec<_> = if id == "source" {
            let missing = data["source_only_control"]["missing"].as_array().unwrap();
            assert!(
                missing.contains(&Value::from("Inspection camera"))
                    && missing.contains(&Value::from("Studio key"))
            );
            vec![false]
        } else {
            runs.iter()
                .filter(|r| r["id"].as_str().unwrap().starts_with(id))
                .map(|r| {
                    r["retained"]["Inspection camera"] == true
                        && r["retained"]["Studio key"] == true
                })
                .collect()
        };
        assert!(!passed.is_empty());
        let n = passed.iter().filter(|&&x| x).count();
        let result = if n == 0 {
            t("缺少相机和灯光", "Camera and light missing").into()
        } else {
            format!(
                "{n}/{} {}",
                passed.len(),
                t("保留相机和灯光", "kept camera and light")
            )
        };
        write!(table, "\n| {name}{flag} | {result} |").unwrap();
        write!(
            chart,
            r#"<div class="check-row"><strong>{name}</strong><div aria-hidden="true">"#
        )
        .unwrap();
        for ok in passed {
            chart.push_str(if ok {
                "<i>✓</i>"
            } else {
                r#"<i class="lost">×</i>"#
            });
        }
        write!(chart, "</div><span>{result}</span></div>").unwrap();
    }
    chart.push_str("</figure>");
    Figure {
        tag: "retest",
        table,
        chart,
    }
}
