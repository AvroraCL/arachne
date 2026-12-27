#[path = "../src/geometry_mask_links.rs"]
mod geometry_mask_links;
use geometry_mask_links::remap;
use serde_json::json;

#[test]
fn object_names_follow_reordering_but_never_guess_when_ambiguous() {
    let unclear = "几何蒙版无法匹配未命名或重名的部件，请先统一部件名称或烘焙图层";
    let missing = "几何蒙版所选部件不在对应材质中，请检查目标材质或先烘焙图层";
    let mut case = json!({"source":[[1,"Keel"],[2,"Dorsal"]], "target":[[1,"Dorsal"],[2,"Keel"]],
        "sameModel":false, "objects":[2,1]});
    let apply = |case: &serde_json::Value| remap(&serde_json::to_vec(case).unwrap());
    assert_eq!(apply(&case), Ok(vec![1, 2]));
    case["target"] = json!([[2, "Dorsal"], [4, "Dorsal"]]);
    assert_eq!(apply(&case), Err(unclear));
    case["target"] = json!([[1, "Keel"]]);
    assert_eq!(apply(&case), Err(missing));
    case["source"] = json!([[1, "Keel"], [2, "Keel"]]);
    assert_eq!(apply(&case), Err(unclear));
    case["sameModel"] = json!(true);
    assert_eq!(apply(&case), Err(missing));
    case["target"] = case["source"].clone();
    assert_eq!(apply(&case), Ok(vec![2, 1]));
}
