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
