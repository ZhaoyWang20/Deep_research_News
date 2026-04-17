# 稳定化目标

当前优先级：
1. 接口稳定
2. 输出稳定
3. 可观测
4. 可恢复
5. 可被总控编排

## 1. 接口稳定
- `run.js` 保持固定 CLI 参数：`step? --movie_code --date --input_dir`
- 每一步固定输入 / 输出文件名
- provider request / dispatch 文件结构固定
- 不把临时 prompt 结构当接口

## 2. 输出稳定
- Step 1 固定输出：`fact_skeleton.md/json`
- Step 2 固定输出：`write_package.md/json`
- Step 3 固定输出：`plot_script_v1.md/json`
- exports 固定输出：`<date>_<movie_code>_plot_script.md/json`
- 缓存固定输出：`latest_*` + `history/*`

## 3. 可观测
- 每一步必须写 `run_log.json`
- 根目录必须写 `status.json`
- provider request / dispatch 文件可追溯
- 失败必须能定位到 step 和文件

## 4. 可恢复
- 从 step1 / step2 / step3 任意启动
- 若 step1 / step2 已存在，step3 可单独重跑
- 若 exports 缺失但 stage_3 产物存在，可重新导出
- 若 provider request 已存在，可重复 dispatch

## 5. 可被总控编排
- 总控只需要调用固定 CLI
- 总控只需要读 `status.json` 与各步 `run_log.json`
- 总控只需要判断标准输出文件是否存在
- 总控不需要理解 Gemini 页面细节
