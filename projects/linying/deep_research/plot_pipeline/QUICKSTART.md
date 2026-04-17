# QUICKSTART

## 1. 准备输入目录

复制模板：

```bash
mkdir -p projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/input
cp projects/linying/deep_research/plot_pipeline/input_template/* projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/input/
```

## 2. 填写输入文件
至少填写：
- `movie_meta.json`
- 一份或多份 `source_*.md`

## 3. 运行

整条工作流：

```bash
bash scripts/plot_pipeline/run_plot_pipeline.sh <movie_code> <date> projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/input
```

分步运行：

```bash
bash scripts/plot_pipeline/run_plot_pipeline.sh <movie_code> <date> <input_dir> step1
bash scripts/plot_pipeline/run_plot_pipeline.sh <movie_code> <date> <input_dir> step2
bash scripts/plot_pipeline/run_plot_pipeline.sh <movie_code> <date> <input_dir> step3
```

## 4. 看结果

最终看：

```text
projects/linying/deep_research/plot_pipeline/<movie_code>/<date>/exports/
```
