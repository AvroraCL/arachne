# Arachne 与 Blender MCP

![任务一、任务二和任务三的 Token 消耗](./images/token-models.png)

每题在两个独立会话中分别运行一次，使用 [Arachne 5f45a38b](https://github.com/MinatoJT/arachne/tree/5f45a38bea4a964116aba70a5c13432e97afa55f) 与 [Blender MCP 84af0467](https://github.com/ahujasid/blender-mcp/tree/84af046753a4ad26861bca6b5993b3890eca846f)。两端运行 Blender 5.2.6 LTS。每个模型使用自己的客户端，比较限于同一模型内部。完整会话包括缓存读取、其他输入、输出和工具重试。缓存读取已包含在 GPT 的输入统计中，按 DeepSeek 的分项统计单独相加。

三题共 12 个 GLB，尺寸全部通过。任务二的四份文件 SHA-256 相同，内圈各有 144 条开放边。GPT 三题与 DeepSeek 前两题的配对提示词逐字相同。DeepSeek 第三题的 Arachne 提示词开头多了“通过”二字。只计完全匹配的前两题，DeepSeek 从 1,093,608 降至 366,656，减少 66.5%。

| 模型 | 工具 | MCP 调用 | 缓存读取 | 其余输入 | 输出 | 完整会话 |
|---|---|---:|---:|---:|---:|---:|
| GPT | arachne插件系统 | 6 | 178,369 | 20,867 | 1,087 | 200,323 |
| GPT | Blender MCP | 24 | 601,366 | 53,033 | 5,883 | 660,282 |
| DeepSeek | arachne插件系统 | 17 | 395,520 | 17,054 | 9,691 | 422,265 |
| DeepSeek | Blender MCP | 34 | 1,286,400 | 20,244 | 56,376 | 1,363,020 |

## 许愿式指令

用户只问“我发现这个七角星有点尖，怎么办？”。两组都使用相同的初始模型与原句，没有追加用户回复。两端采取的操作不同，单列会话用量。

| 模型 | arachne插件系统 | Blender MCP | 观察到的行为 |
|---|---:|---:|---|
| GPT | 175,592 | 113,532 | Arachne 生成了内半径 1.0 的试样。Blender MCP 给出建议并询问是否执行。 |
| DeepSeek | 196,544 | 231,517 | Arachne 询问用户更喜欢哪种轮廓。Blender MCP 将场景中模型的内半径从 0.8 调至 0.95。 |

这些数据反映单次会话的实际用量，不能直接换算成费用或用来预测所有插件任务。
