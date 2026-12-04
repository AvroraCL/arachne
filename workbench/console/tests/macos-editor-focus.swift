import AppKit
import Darwin
import WebKit

@main struct EditorFocusVerification {
    @MainActor static func waitFor(_ description: String, seconds: Double = 30,
                                   _ ready: () async throws -> Bool) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if try await ready() { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw NSError(domain: "Mac editor focus verification", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: description])
    }

    @MainActor static func run(url: URL) async throws {
        let workbench = NativeWorkbench(url: url, autosaveName: nil, dataStore: .nonPersistent())
        guard let view = workbench.window.contentView as? WKWebView else { throw CocoaError(.featureUnsupported) }
        workbench.show()
        defer { workbench.window.orderOut(nil) }
        func js(_ code: String) async throws -> Any? {
            try await view.callAsyncJavaScript(code, arguments: [:], in: nil, contentWorld: .page)
        }
        func project() async throws -> [String: Any]? {
            try await js("""
                const id = new URL(location.href).searchParams.get('project');
                const response = await fetch('/api/projects/' + id);
                return response.ok ? await response.json() : null;
                """) as? [String: Any]
        }
        func nodes() async throws -> Int {
            let paint = try await project()?["paint"] as? [String: Any]
            let graph = paint?["materialGraph"] as? [String: Any]
            return (graph?["nodes"] as? [[String: Any]])?.count ?? 0
        }
        try await waitFor("Activate the native WebKit workbench", seconds: 60) {
            guard workbench.window.isKeyWindow else { return false }
            return (try? await js("return !!window.arachneNativeHost && !!document.querySelector('.editor-viewport[data-state=ready]')")) as? Bool == true
        }
        let vectorSelection = try await js("""
            const {combineUVSelections,transformUVSelection,insideSelectionOutline,selectionDragDelta}=await import('/uv-selection-geometry.mjs');
            const canvas={rect:[0,0,1,1]},cut={rect:[.25,.25,.75,.75]};
            const hole=combineUVSelections(canvas,cut,'subtract');
            const clipped=transformUVSelection(cut,{pivot:[.5,.5],scale:[-1,1],angle:0,offset:[.5,0]});
            const outline={size:8,path:'M1 1V7M7 1V7M3 3V5M5 3V5'};
            const [dx,dy]=selectionDragDelta(cut.rect,-.5/4096,1.5/4096,true);
            return hole.regions[0].length===2&&combineUVSelections(hole,cut,'intersect')===null&&
                   clipped.rect.join(',')==='0.75,0.25,1,0.75'&&
                   insideSelectionOutline(outline,[.25,.5])&&!insideSelectionOutline(outline,[.5,.5])&&
                   Object.is(dx,-0)&&dy===2/4096;
            """) as? Bool
        precondition(vectorSelection == true, "WebKit should execute the Rust vector selection kernel")
        print("PASS native WebKit vector selection")
        // Exercise the workbench GLB decoder on WebKit itself: its ImageBitmap
        // path can return black even though the transparent texel stores white.
        let sourceTexels = try await js("""
            const {createViewportModelLoader}=await import('/viewport-model-loader.mjs');
            const bytes='iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DQ8P//fwYAE3gEfWMlr0IAAAAASUVORK5CYII=',length=atob(bytes).length;
            const {parser}=await createViewportModelLoader().parseAsync({asset:{version:'2.0'},scene:0,scenes:[{}],
              buffers:[{uri:'data:application/octet-stream;base64,'+bytes,byteLength:length}],
              bufferViews:[{buffer:0,byteLength:length}],images:[{bufferView:0,mimeType:'image/png'}],
              textures:[{source:0}]},'');
            const map=await parser.getDependency('texture',0),gl=document.createElement('canvas').getContext('webgl2');
            const texture=gl.createTexture(),buffer=gl.createFramebuffer();
            gl.bindTexture(gl.TEXTURE_2D,texture);
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,map.image);
            gl.bindFramebuffer(gl.FRAMEBUFFER,buffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
            const pixels=new Uint8Array(8);gl.readPixels(0,0,2,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            gl.deleteFramebuffer(buffer);gl.deleteTexture(texture);map.dispose();
            return Array.from(pixels);
            """) as? [Int]
        precondition(sourceTexels == [255,0,0,128,255,255,255,0], "Embedded GLB pigment and alpha should both survive native decoding")
        print("PASS native WebKit embedded GLB color under transparent texels")
        let displayCheck = try await js("""
            const T=await import('three'),{watchViewportColor}=await import('/viewport-display-color.mjs');
            const renderer=new T.WebGLRenderer({preserveDrawingBuffer:true});
            renderer.setSize(32,32);document.body.append(renderer.domElement);
            const gl=renderer.getContext(),scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,4);
            camera.position.z=1;
            const rgb=[1.09,.01,.04],surface=new T.MeshBasicMaterial({color:new T.Color(...rgb),toneMapped:false});
            const plane=new T.PlaneGeometry(2,2);scene.add(new T.Mesh(plane,surface));
            let chosen;const settings=watchViewportColor(renderer,'srgb',space=>{chosen=space;});
            const rows=[];
            try{
              for(const mode of ['srgb','auto','srgb','auto']){
                settings.setPreference(mode);renderer.render(scene,camera);
                const bytes=new Uint8Array(4);gl.readPixels(16,16,1,1,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
                const [r,g,b]=rgb,p3=chosen==='display-p3';
                const linear=p3?[.822462*r+.177538*g,.033194*r+.966806*g,.017083*r+.072397*g+.91052*b]:rgb;
                const expected=linear.map(v=>Math.round(255*Math.min(1,v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055)));
                if(expected.some((v,i)=>Math.abs(v-bytes[i])>1))throw Error(chosen+' '+bytes+' vs '+expected);
                // Trigger WebKit's normal snapshot path before switching again.
                renderer.domElement.toDataURL();
                rows.push(chosen+' ['+bytes.slice(0,3)+']');
              }
              return rows.join(' → ');
            }finally{settings.dispose();surface.dispose();plane.dispose();renderer.dispose();renderer.domElement.remove();}
            """) as? String
        print("PASS native WebKit viewport RGB transforms: "+(displayCheck ?? ""))
        _ = try await js("""
            document.querySelector('[data-area-mode=modeling]').click();
            """)
        try await waitFor("Show material nodes without activating them") {
            try await js("return document.querySelectorAll('.editor-area[data-editor=shader] .shader-node').length > 1") as? Bool == true
        }
        let baseline = try await js("return document.querySelectorAll('.editor-area[data-editor=shader] .shader-node').length") as? Int ?? 0
        let savedNodeCount = try await nodes()
        precondition(savedNodeCount == 0, "Opening the editor must not save the default graph")
        try await waitFor("Focus the loaded node canvas") {
            try await js("""
                const stage=document.querySelector('[data-editor=shader] .shader-stage');
                if (!stage || stage.hidden || !stage.querySelector('.shader-node')) return false;
                stage.focus();
                return document.activeElement === stage;
                """) as? Bool == true
        }
        workbench.perform("selectAll")
        try await waitFor("Select all nodes through native command") {
            try await js("return document.querySelectorAll('.shader-node.selected').length") as? Int == baseline
        }
        let pasteboard = NSPasteboard.general
        let initialChangeCount = pasteboard.changeCount
        let previous = (pasteboard.pasteboardItems ?? []).map { item in
            item.types.compactMap { type in item.data(forType: type).map { (type, $0) } }
        }
        let tag = "arachne-material-nodes/v1\n"
        let text = "阿拉克涅中文系统菜单验收"
        var copiedNodes: String?
        var testPNG: Data?
        // Don't overwrite unrelated clipboard activity while this window is open.
        defer {
            let current = pasteboard.string(forType: .string)
            if current == text || (copiedNodes != nil && current == copiedNodes)
                || (testPNG != nil && pasteboard.data(forType: .png) == testPNG) {
                pasteboard.clearContents()
                let items = previous.compactMap { entries -> NSPasteboardItem? in
                    guard !entries.isEmpty else { return nil }
                    let item = NSPasteboardItem()
                    for (type, value) in entries { item.setData(value, forType: type) }
                    return item
                }
                if !items.isEmpty { pasteboard.writeObjects(items) }
            }
        }
        workbench.perform("copy")
        try await waitFor("Copy nodes to the system clipboard") {
            pasteboard.changeCount != initialChangeCount && pasteboard.string(forType: .string)?.hasPrefix(tag) == true
        }
        copiedNodes = pasteboard.string(forType: .string)
        workbench.perform("paste")
        try await waitFor("Paste nodes only into the active editor") { try await nodes() == 2 * baseline - 1 }
        workbench.perform("undo")
        try await waitFor("Undo the complete node paste in one step") { try await nodes() == savedNodeCount }
        _ = try await js("""
            const input = document.createElement('input'); input.id='native-focus-probe';
            input.style.cssText = 'position:fixed;z-index:2147483647;left:20px;top:75px;width:240px';
            input.value='阿拉克涅中文系统菜单验收';
            document.body.append(input); input.focus(); input.select();
            """)
        workbench.perform("cut")
        try await waitFor("Cut the focused Chinese text using AppKit") {
            guard pasteboard.string(forType: .string) == text else { return false }
            return try await js("return document.getElementById('native-focus-probe').value") as? String == ""
        }
        workbench.perform("paste")
        try await waitFor("Paste back to the same text input without changing the project") {
            guard try await nodes() == savedNodeCount else { return false }
            return try await js("return document.getElementById('native-focus-probe').value") as? String == text
        }
        _ = try await js("""
            const old=document.getElementById('native-focus-probe'), input=old.cloneNode();
            input.value=''; old.replaceWith(input); input.focus();
            """)
        workbench.perform("paste")
        try await waitFor("Paste an independent text edit") {
            try await js("return document.getElementById('native-focus-probe').value") as? String == text
        }
        let textRevision = try await project()?["revision"] as? Int
        workbench.perform("undo")
        try await waitFor("Undo in the focused text input without changing the graph") {
            guard try await project()?["revision"] as? Int == textRevision else { return false }
            return try await js("return document.getElementById('native-focus-probe').value") as? String == ""
        }
        workbench.perform("redo")
        try await waitFor("Redo in the focused text input") {
            try await js("return document.getElementById('native-focus-probe').value") as? String == text
        }
        _ = try await js("document.getElementById('native-focus-probe').remove()")
        print("PASS native WebKit node select/copy/paste/undo and focused Chinese text cut/paste/undo/redo")
        _ = try await js("document.querySelector('[data-area-mode=drawing]').click()")
        try await waitFor("Create a drawing from the Mac workbench") {
            try await js("""
                const button=Array.from(document.querySelectorAll('[data-editor=image] button')).find(button=>button.textContent.trim()==='新建图像');
                if (!button || button.disabled) return false;
                button.click(); return true;
                """) as? Bool == true
        }
        try await waitFor("Confirm drawing dimensions") {
            try await js("""
                const create=document.querySelector('.image-size-dialog button[type=submit]');
                if (!create) return false;
                create.click(); return true;
                """) as? Bool == true
        }
        try await waitFor("Focus the drawing canvas") {
            try await js("""
                const canvas=document.querySelector('[data-editor=image] canvas[aria-label="图像文档画布"]');
                if (!canvas || canvas.hidden) return false;
                canvas.focus(); return document.activeElement===canvas;
                """) as? Bool == true
        }
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 16, pixelsHigh: 12,
                                            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
            throw CocoaError(.featureUnsupported)
        }
        guard let pixels = bitmap.bitmapData else { throw CocoaError(.featureUnsupported) }
        for y in 0..<12 { for x in 0..<16 {
            let start = y * bitmap.bytesPerRow + x * 4
            pixels[start] = 64; pixels[start+1] = 128; pixels[start+2] = 192; pixels[start+3] = 255
        }}
        guard let png = bitmap.representation(using: .png, properties: [:]) else { throw CocoaError(.fileWriteUnknown) }
        testPNG = png
        pasteboard.clearContents(); pasteboard.setData(png, forType: .png)
        workbench.perform("paste")
        try await waitFor("Paste pixels into the active canvas, preserving their original size") {
            try await js("""
                const id = new URL(location.href).searchParams.get('project');
                const response = await fetch('/api/projects/' + id);
                if (!response.ok) return false;
                const paint=(await response.json()).paint;
                const layer=Object.values(paint.imageDocuments||{}).flatMap(doc=>doc.layers).find(layer=>layer.kind==='image');
                const asset=layer&&paint.assets[layer.asset];
                return asset?.width===16 && asset?.height===12;
                """) as? Bool == true
        }
        try await waitFor("Finish updating the drawing clipboard controls") {
            try await js("""
                const editor=document.querySelector('[data-editor=image]');
                const copy=editor.querySelector('button[aria-label="复制图像选区"]');
                const canvas=editor.querySelector('canvas[aria-label="图像文档画布"]');
                if (!copy || copy.disabled) return false;
                canvas.focus(); return document.activeElement===canvas;
                """) as? Bool == true
        }
        let beforeCopy = pasteboard.changeCount
        workbench.perform("copy")
        do {
            try await waitFor("Copy the drawing through the native image clipboard") {
                guard pasteboard.changeCount != beforeCopy, let data = pasteboard.data(forType: .png),
                      let bitmap = NSBitmapImageRep(data: data), bitmap.pixelsWide == 4096, bitmap.pixelsHigh == 4096 else { return false }
                testPNG = data; return true
            }
        } catch {
            let diagnosis = try? await js("""
                return JSON.stringify({active:document.activeElement?.ariaLabel,
                  status:document.querySelector('[data-editor=image] .editor-message')?.textContent,
                  notice:document.getElementById('status')?.textContent,
                  copy:document.querySelector('[aria-label="复制图像选区"]')?.disabled});
                """)
            fputs("Image copy diagnosis: \(diagnosis ?? "unavailable"), clipboard changed: \(pasteboard.changeCount != beforeCopy)\n", stderr)
            throw error
        }
        let wideWritten = try await js("""
            const canvas=document.createElement('canvas');
            canvas.width=5000; canvas.height=32;
            const ctx=canvas.getContext('2d'); ctx.fillStyle='#4080c0'; ctx.fillRect(0,0,5000,32);
            return await window.webkit.messageHandlers.arachneImageClipboard.postMessage(canvas.toDataURL('image/png').split(',')[1]);
            """) as? Bool
        let widePNG = pasteboard.data(forType: .png)
        if wideWritten == true { testPNG = widePNG }
        precondition(wideWritten == true && widePNG.flatMap { NSBitmapImageRep(data: $0) }?.pixelsWide == 5000,
                     "The native reply must confirm the new wide PNG is already on the clipboard")
        let rejected = try await js("""
            return await window.webkit.messageHandlers.arachneImageClipboard.postMessage('invalid');
            """) as? Bool
        precondition(rejected == false && pasteboard.data(forType: .png) == widePNG,
                     "A rejected clipboard request must leave the previous content intact")
        workbench.perform("save")
        try await waitFor("Publish the drawing draft using the native Save command") {
            try await js("return document.getElementById('project-save-state').dataset.state==='saved'") as? Bool == true
        }
        let closing = await withCheckedContinuation { continuation in
            workbench.prepareToQuit { continuation.resume(returning: $0) }
        }
        precondition(closing == "ready", "Saved changes should leave the native window ready to quit")
        print("PASS native WebKit image paste/copy, wide PNG acknowledgement and rejection, saved document and quit check")
    }

    @MainActor static func main() {
        let args = CommandLine.arguments
        guard args.count == 2, let url = URL(string: args[1]), url.host == "127.0.0.1" else {
            fputs("Usage: macos-editor-focus URL\n", stderr); exit(2)
        }
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        Task { @MainActor in
            do { try await run(url: url); exit(0) }
            catch { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
        }
        app.run()
    }
}
