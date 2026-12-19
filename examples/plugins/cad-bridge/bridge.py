"""AEP adapter. The host owns the project, destination and all geometry provenance."""
import json
import os
import sys


def load_kernel():
    try:
        import OCP
        from OCP import (BRep, BRepAlgoAPI, BRepBuilderAPI, BRepCheck, BRepFilletAPI,
                         BRepPrimAPI, BRepAdaptor, BRepGProp, GProp, GeomAbs,
                         IFSelect, IGESControl, STEPCAFControl, STEPControl, TCollection,
                         TDataStd, TDocStd, TopAbs, TopExp, TopLoc, TopTools, TopoDS, XCAFDoc, gp)
    except ImportError as exc:
        raise RuntimeError("请先按 CAD Bridge 说明安装独立 Open CASCADE 运行环境") from exc
    return OCP


def elements(shape, kind):
    it = oc.TopExp.TopExp_Explorer(shape, kind)
    while it.More():
        yield it.Current()
        it.Next()


def solid_count(shape):
    if shape.IsNull() or not oc.BRepCheck.BRepCheck_Analyzer(shape).IsValid():
        raise ValueError("无效的边界表示")
    solids = list(elements(shape, oc.TopAbs.TopAbs_SOLID))
    if not solids:
        raise ValueError("没有生成实体")
    for solid in solids:
        props = oc.GProp.GProp_GProps()
        oc.BRepGProp.BRepGProp.VolumeProperties_s(solid, props)
        if not props.Mass() > 0 or not all(oc.BRep.BRep_Tool.IsClosed_s(s)
                for s in elements(solid, oc.TopAbs.TopAbs_SHELL)):
            raise ValueError("实体不闭合或体积无效")
    return len(solids)


def boolean(left, right, method):
    op = {"difference": oc.BRepAlgoAPI.BRepAlgoAPI_Cut,
          "union": oc.BRepAlgoAPI.BRepAlgoAPI_Fuse,
          "intersection": oc.BRepAlgoAPI.BRepAlgoAPI_Common}[method](left, right)
    if not op.IsDone():
        raise ValueError("布尔运算失败")
    result = op.Shape()
    solid_count(result)
    return result


def make_part(part):
    x, h, z = [v * 1000 for v in part["size"]]
    gp = oc.gp
    if part["shape"] == "cube":
        shape = oc.BRepPrimAPI.BRepPrimAPI_MakeBox(gp.gp_Pnt(-x/2, -h/2, -z/2), x, h, z).Shape()
    elif part["shape"] in ("cylinder", "ring") and x == z:
        def cylinder(radius, pad):
            axis = gp.gp_Ax2(gp.gp_Pnt(0, -h/2-pad, 0), gp.gp_Dir(0, 1, 0))
            return oc.BRepPrimAPI.BRepPrimAPI_MakeCylinder(axis, radius, h + 2*pad).Shape()
        shape = cylinder(x/2, 0)
        if part["shape"] == "ring":
            shape = boolean(shape, cylinder(part["radius"]*1000, h/2), "difference")
    else:
        raise ValueError("不支持此基本体")
    if part.get("bevel"):
        fillet = oc.BRepFilletAPI.BRepFilletAPI_MakeFillet(shape)
        edges = oc.TopTools.TopTools_IndexedMapOfShape()
        oc.TopExp.TopExp.MapShapes_s(shape, oc.TopAbs.TopAbs_EDGE, edges)
        for i in range(1, edges.Extent()+1):
            edge = oc.TopoDS.TopoDS.Edge(edges.FindKey(i))
            if part["shape"] == "cylinder" and oc.BRepAdaptor.BRepAdaptor_Curve(edge).GetType() != oc.GeomAbs.GeomAbs_Circle:
                continue
            fillet.Add(part["bevel"]*1000, edge)
        fillet.Build()
        if not fillet.IsDone():
            raise ValueError("无法生成指定的圆角")
        shape = fillet.Shape()
    pose = gp.gp_Trsf()
    pose.SetValues(*(v * (1000 if j == 3 else 1) for row in part["placement"][:3]
                     for j, v in enumerate(row)))
    result = oc.BRepBuilderAPI.BRepBuilderAPI_Transform(shape, pose, True).Shape()
    solid_count(result)
    return result


def write_step(design, parts, target):
    # Placement is already applied in world millimeters. All assembly links are identity.
    string = oc.TCollection.TCollection_ExtendedString
    doc = oc.TDocStd.TDocStd_Document(string("BinXCAF"))
    tool = oc.XCAFDoc.XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    loc = oc.TopLoc.TopLoc_Location()

    def label(item, name):
        oc.TDataStd.TDataStd_Name.Set_s(item, string(name, True))
        return item

    root = label(tool.NewShape(), "Arachne")
    groups = {p["node"]: p for p in design["groups"] + design["parts"]}
    labels = {None: root}

    def parent_label(node):
        trail = []
        while node not in labels:
            if node not in groups or len(trail) >= len(groups):
                raise ValueError("装配关系无效")
            trail.append(node)
            node = groups[node]["parent"]
        for child in reversed(trail):
            item = groups[child]
            name = item.get("name") or "Group " + str(child)
            labels[child] = label(tool.NewShape(), name)
            label(tool.AddComponent(labels[item["parent"]], labels[child], loc), name)
        return labels[node]

    parents = {p["parent"] for p, _ in parts}
    for p, shape in parts:
        group = parent_label(p["node"] if p["node"] in parents else p["parent"])
        item = label(tool.AddShape(shape, False), p["name"])
        label(tool.AddComponent(group, item, loc), p["name"])
    tool.UpdateAssemblies()
    writer = oc.STEPCAFControl.STEPCAFControl_Writer()
    writer.SetNameMode(True)
    ok = oc.IFSelect.IFSelect_RetDone
    if not writer.Transfer(doc, oc.STEPControl.STEPControl_AsIs) or writer.Write(target) != ok:
        raise ValueError("STEP 写入失败")
    reader = oc.STEPControl.STEPControl_Reader()
    if reader.ReadFile(target) != ok or not reader.TransferRoots():
        raise ValueError("STEP 回读失败")
    if solid_count(reader.OneShape()) != sum(solid_count(s) for _, s in parts):
        raise ValueError("STEP 实体数量与源部件不符")


def write_iges(parts, target):
    oc.IGESControl.IGESControl_Controller.Init_s()
    writer = oc.IGESControl.IGESControl_Writer("MM", 0)
    writer.Model().ChangeGlobalSection().SetAuthorName(oc.TCollection.TCollection_HAsciiString("Arachne"))
    for part, shape in parts:
        if not writer.AddShape(shape):
            raise ValueError(part["name"] + " 无法写入 IGES")
    if not writer.Write(target):
        raise ValueError("IGES 写入失败")
    reader = oc.IGESControl.IGESControl_Reader()
    if reader.ReadFile(target) != oc.IFSelect.IFSelect_RetDone or not reader.TransferRoots():
        raise ValueError("IGES 回读失败")
    faces = sum(1 for _ in elements(reader.OneShape(), oc.TopAbs.TopAbs_FACE))
    expected = sum(1 for _, s in parts for _ in elements(s, oc.TopAbs.TopAbs_FACE))
    if faces != expected or not faces:
        raise ValueError(f"IGES 曲面数量不符 ({faces}/{expected})")


def run(method, params):
    global oc
    design = params["design"]
    args = params["args"]
    if design["version"] != 1 or design["units"] != "m":
        raise ValueError("参数协议或单位无效")
    issues = list(design["issues"])
    tools = set(design.get("tools", []))
    parts = {p["node"]: p for p in design["parts"]}
    shapes = {}
    if parts:
        oc = load_kernel()
    for node, p in parts.items():
        try:
            shapes[node] = make_part(p)
        except Exception as exc:
            issues.append({"node": node, "name": p["name"], "reason": str(exc)[:180]})
    for op in design.get("operations", []):
        node = op["node"]
        if node not in shapes:
            continue
        try:
            if op["cutter"] not in shapes:
                raise ValueError("切割体不可用")
            shapes[node] = boolean(shapes[node], shapes[op["cutter"]], op["type"])
        except Exception as exc:
            del shapes[node]
            issues.append({"node": node, "name": parts[node]["name"], "reason": str(exc)[:180]})
    visible = [(parts[n], s) for n, s in shapes.items() if n not in tools]
    report = {"partCount": len(visible), "solidCount": sum(solid_count(s) for _, s in visible),
              "issues": issues, "units": "mm"}
    if params["preview"] or method.endswith(".check"):
        report["parts"] = [{"name": p["name"], "size": [v*1000 for v in p["size"]],
                            "bore": p["radius"]*2000 if p["shape"] == "ring" else None}
                           for p, _ in visible]
        report["summary"] = f"可导出 {len(visible)} 个部件，{len(issues)} 个需要检查"
        for row in report["parts"][:12]:
            dimensions = " × ".join(f"{x:g}" for x in row["size"])
            hole = f'，孔径 {row["bore"]:g} mm' if row["bore"] else ""
            report["summary"] += f'\n{row["name"]}  {dimensions} mm{hole}'
        for issue in issues[:12]:
            report["summary"] += f'\n{issue["name"]}  {issue["reason"]}'
        return report
    if not visible or issues and not args["skip"]:
        msg = "、".join(f'{p["name"]}（{p["reason"]}）' for p in issues[:5])
        raise ValueError("未导出，请检查部件" + (" " + msg if msg else "，没有可用实体"))
    fmt = args["format"].lower()
    if fmt == "step":
        write_step(design, visible, "result.step")
    elif fmt == "iges":
        write_iges(visible, "result.iges")
    else:
        raise ValueError("未知格式")
    summary = f'{fmt.upper()} 已生成，导出 {len(visible)} 个部件'
    if issues:
        summary += "，跳过 " + "、".join(str(i["name"]) for i in issues[:12])
    return dict(report, outputFormat=fmt, summary=summary)


if __name__ == "__main__":
    request = json.load(sys.stdin)
    # OCCT writers also print progress to the native stdout descriptor.
    reply = {"jsonrpc": "2.0", "id": request["id"]}
    channel = os.dup(1)
    os.dup2(2, 1)
    try:
        reply["result"] = run(request["method"], request["params"])
    except Exception as error:
        reply["error"] = {"code": -32000, "message": str(error)[:380] or type(error).__name__}
    with os.fdopen(channel, "w", encoding="utf-8") as out:
        json.dump(reply, out, ensure_ascii=False)
