use std::process::Command;

fn help(args: &[&str]) -> String {
    let out = Command::new(env!("CARGO_BIN_EXE_arachne"))
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}: {out:?}");
    String::from_utf8(out.stdout).unwrap()
}

#[test]
fn quick_recipes_keep_full_clap_help_discoverable() {
    let cases: &[(&[&str], &str, &str)] = &[
        (&[], "material layers", "studio schema"),
        (&["animation", "render"], "oidn-detail", "--bitrate"),
        (&["environment", "edit"], "--wetness", "--hdr-width"),
        (&["project", "open"], "--attachment", "--data-dir"),
        (&["draw"], "--confirm", "--region-grid"),
        (&["view"], "--size", "--compare-materials"),
    ];
    for &(path, recipe, detail) in cases {
        let quick = help(&[path, &["--help"]].concat());
        let full = help(&[&["help"][..], path].concat());
        assert_eq!(quick, help(&[path, &["-h"]].concat()));
        assert!(quick.contains(recipe));
        assert!(quick.contains(&format!("arachne help {}", path.join(" "))));
        assert!(full.contains(detail));
        assert!(quick.len() * 2 < full.len(), "{path:?}");
    }
}

#[test]
fn global_options_and_other_commands_still_use_clap() {
    assert_eq!(
        help(&["--brief", "project", "open", "-h"]),
        help(&["project", "open", "--help"])
    );
    assert_eq!(help(&["render", "--help"]), help(&["help", "render"]));
    let full = help(&["help", "draw"]);
    assert!(full.contains("polygon") && full.contains("--if-revision"));
}

#[test]
fn animation_help_is_scoped_and_syntax_repairs_do_not_edit() {
    let overview = help(&["animation", "-h"]);
    assert!(overview.contains("edit -h") && !overview.contains("material layers"));
    let edit = help(&["animation", "edit", "-h"]);
    assert!(edit.contains("--fov") && edit.contains("--from") && edit.contains("orthoHeight"));
    for (args, hint) in [
        (
            vec!["edit", "--camera", "view", "--frame", "8", "--field", "fov"],
            "--field FIELD --set VALUE",
        ),
        (
            vec![
                "edit",
                "--camera",
                "view",
                "--frame",
                "8",
                "--field",
                "fieldOfView",
                "--set",
                "38",
            ],
            "--field fov",
        ),
        (
            vec![
                "key",
                "--kind",
                "camera",
                "--target",
                "view",
                "--frame",
                "8",
                "--channel",
                "9",
                "--set",
                "38",
            ],
            "--if-revision",
        ),
        (vec!["edit", "--from", "-", "--frame", "8"], "--from"),
    ] {
        let out = Command::new(env!("CARGO_BIN_EXE_arachne"))
            .arg("animation")
            .args(args)
            .arg("--json")
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(2));
        let err: serde_json::Value = serde_json::from_slice(&out.stderr).unwrap();
        assert_eq!(err["code"], "usage");
        assert!(err["message"].as_str().unwrap().contains(hint), "{err}");
    }
}

#[test]
fn all_editable_water_and_sky_flags_stay_discoverable() {
    let short = help(&["environment", "edit", "-h"]);
    let full = help(&["help", "environment", "edit"]);
    for line in full.lines() {
        let flag = line.split_whitespace().next().unwrap_or_default();
        if flag.starts_with("--") && !matches!(flag, "--json" | "--data-dir" | "--default-output") {
            assert!(
                short
                    .split_whitespace()
                    .any(|word| word.trim_start_matches('[') == flag),
                "environment help lost {flag}"
            );
        }
    }
}
