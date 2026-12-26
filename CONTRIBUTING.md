# 贡献指南与贡献者

[提交 PR](#提交-pr)　[非代码参与](#怎样参与)　[Pull requests](#pull-requests)　[Non-code contributions](#how-to-contribute)

## 提交 PR

感谢你愿意改进阿拉克涅。**本地可以分多次提交，同一轮改动请自测后集中推送，准备好再请求一次审查。** 这样能减少重复通知、CI 排队和反复验证，也让维护者知道该看哪个版本。

### 动手前

- 小修复和文档更正可以直接提 PR。新功能、工程格式变更或跨模块改动，请先在[已有或新建的 Issue](https://github.com/AvroraCL/arachne/issues) 里说明使用场景、改动范围和验收方法，和维护者确认方向。
- 一个 PR 解决一个问题，相关测试和必要文档放在一起。已有相关 PR 在审，请先处理反馈，后续修正继续推到原分支。大型演示素材可以用链接提供。

### 请求审查前

1. 按[开发说明](docs/development.zh-CN.md)在本地验证改动。修复缺陷时，说明怎么复现、修复前后有什么变化，能自动复现的请补回归测试。纯文档改动核对内容和链接即可。
2. 涉及创作数据时，用工程副本跑一次常用流程，再试一种可能出错的情况。例如导入导出要核对多物体、材质和各套 UV，录制回放要确认操作失败后不会多出物体。按实际影响选择用例。
3. 在 PR 里写清测试环境、复现步骤或命令、预期和实测结果。没测的平台、已知限制请直接注明。使用 AI 辅助时，也请亲自审阅改动并核对结果。

### 更新与复审

尚在探索时可以开草稿（Draft），并写明想讨论的问题。收到反馈后，请先在本地完成这一轮修改和验证，再集中推送。更新 PR 描述或留一条汇总，说明修了什么、如何复测、还有什么待确认。无需逐次留言或重复 @ 维护者。

## Pull requests

Thank you for improving Arachne. **Make as many local commits as you need. Test each round of changes, push them together, and request review once when ready.** This keeps notifications and CI runs manageable and makes it clear which revision to review.

- **Agree on scope.** Small fixes and documentation edits can go straight to a PR. For new features, project format changes or work across several modules, discuss the use case, scope and acceptance criteria in an [issue](https://github.com/AvroraCL/arachne/issues) first.
- **Keep one goal per PR.** Include relevant tests and documentation. Address outstanding feedback on related PRs first and keep fixes on the original branch. Link large demo assets separately.
- **Verify locally.** Follow the [development guide](docs/development.en.md). For a bug, describe how to reproduce it and what changed. Add a regression test where practical. For documentation alone, check the text and links.
- **Protect creative work.** On a project copy, try a typical workflow and a relevant edge case. For example, compare objects, materials and all UV sets after a round trip, or check that replay skips a failed operation.
- **Report what you tested.** Include the environment, steps or commands, expected and actual results, known limitations and untested platforms. Personally review and verify AI-assisted changes too.
- **Coordinate reviews.** Use a draft for early feedback and state the question. After a round of fixes, update the PR description or post one summary with changes, retest steps and open questions. Avoid per-commit comments and repeated mentions.

## 专业顾问与贡献者 / Advisors & Contributors

感谢每一位用真实项目检验阿拉克涅的创作者。你们的专业经验和审美判断帮助我们发现创作中容易忽略的问题，决定优先改进哪些功能。

Thank you to the artists and designers who put Arachne to the test on real projects. Your experience and eye for detail help us spot problems in everyday workflows and decide what to improve first.

## 非代码贡献者 / Non-code Contributors

<table>
  <tr>
    <td align="center" width="140">
      <a href="https://live.warthunder.com/user/108004346/">
        <img src="docs/images/contributors/TR_Richelieu.jpg" width="84" height="84" alt="TR_Richelieu"><br>
        <strong>TR_Richelieu</strong>
      </a>
    </td>
    <td>
      <strong>《战争雷霆》载具涂装</strong>　<a href="https://live.warthunder.com/user/108004346/">WT Live 主页</a><br><br>
      在制作 AGS 涂装时，他用截图记录了两个问题，分别是 OBJ 文件无法直接打开，以及整车导入在 UV 校验时受阻。他还分享了实际 Token 用量，帮助我们改进模型导入并精简命令行帮助。<br>
      <sub><em>While creating an AGS skin for War Thunder, TR_Richelieu shared screenshots of issues opening OBJ files and validating UVs on the full vehicle, along with actual token usage. This feedback helped us improve model import and CLI help.</em></sub>
    </td>
  </tr>
</table>

## 社区贡献者与衍生项目作者 / Contributors & Community Derivatives

<table>
  <tr>
    <td align="center" width="140">
      <a href="https://github.com/HAREKAZE-467">
        <img src="https://github.com/HAREKAZE-467.png?size=160" width="84" height="84" alt="HAREKAZE-467"><br>
        <strong>HAREKAZE-467</strong>
      </a>
    </td>
    <td>
      <strong><a href="https://github.com/HAREKAZE-467/Chromove">Chromove 随形布色</a></strong> · 3D 模型涂装与贴图工作流<br><br>
      基于阿拉克涅开发的衍生涂装工具，围绕《战争雷霆》及载具/道具探索 3D/2D 双视图联动贴花、曲面蒙版、DDS/BLK 导出核对与悬浮 AI 改稿。<br>
      <sub><em>Arachne-based livery tool featuring 3D/2D dual-view decal editing, surface masking, DDS/BLK checks, and floating AI-assisted revisions.</em></sub>
    </td>
    <td align="center" width="260">
      <a href="https://github.com/HAREKAZE-467/Chromove">
        <img src="https://raw.githubusercontent.com/HAREKAZE-467/Chromove/main/docs/images/Chromove-J35.png" width="240" alt="Chromove 随形布色作品展示">
      </a>
    </td>
  </tr>
</table>

## 怎样参与

即使没有 GitHub 账号、不会写代码，你也可以为阿拉克涅做贡献。

- **分享工作经验**　告诉我们你想完成什么、哪一步最费时间，以及你希望怎样操作。
- **反馈问题**　请附上软件版本、操作系统、复现步骤和实际结果。如果方便，可以附上截图或能复现问题的小工程。

你可以在看到阿拉克涅介绍的社区留言，也可以通过 [GitHub Issues](https://github.com/AvroraCL/arachne/issues) 反馈。经你同意，我们会在本页列出你的昵称、专业领域和具体贡献，也可以附上你的作品集链接。

## How to contribute

You can contribute without writing code or having a GitHub account.

- **Share your workflow.** Tell us what you wanted to make, which step took the most time and how you’d like it to work.
- **Report a problem.** Include your Arachne version, operating system, steps to reproduce the issue and what happened. A screenshot or a small sample project can help.

Leave a comment where you first heard about Arachne or use [GitHub Issues](https://github.com/AvroraCL/arachne/issues). With your permission, we’ll list your preferred name, area of expertise and contributions here. We can also link to your portfolio if you’d like.
