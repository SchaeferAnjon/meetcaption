# MeetCaption AI 测试集

30 道题，量问 AI、AI 回答、听不清时的快速回答答得对不对。每次改了喂料、提示词、引擎，跑一遍比分数。

```
cd apps/meetcaption
node test/ai-eval/run.mjs --engine deepseek          # 读 MeetCaption 设置里的 DeepSeek Key（不打印），判分用本机 Claude Code
node test/ai-eval/run.mjs --engine claude-code       # 本机 Claude Code 答（走软件的 MEETCAPTION_LLM=claude-code）
node test/ai-eval/run.mjs --engine fake              # 离线假引擎，关键词判分（单测 test/ai-eval.test.js 就是它）
  --only A1,B3     只跑几题
  --judge keys     不调 AI、按关键词判分
  --jobs 1         同时答几题（量首字延迟时保持 1：判分和答题分开跑，答题时机器别太忙）
  --out 文件       结果 JSON，默认 results/<引擎>-<时间>.json
```

会员没接：会员的凭据是开一场才发的场次票，跑一遍会扣真实账号的场次。本机 Claude Code 出字是一次给齐的，首字延迟只看 DeepSeek 那一列。

## 文件

- `cases.json`：30 题。`kind` 是 `ask`（问 AI，走 `class/ask.js`）、`answer`（AI 回答，走答题助手）、`asker`（不调 AI，查整节课认提问是老师还是学生）。`at` 是按键、发问那一刻，只看得到这之前的字幕。`expect` 里：
  - `core` 核心要点（判分看它，讲到三分之二算过），`nice` 了解即可（只记录）；每条的 `keys` 给离线判分用。AI 判分照「意思对就算，不揪口语小错」。
  - `must` 每组至少出现一个词，`mustNot` 一个都不能有；`picked` 是 AI 回答挑中的问题里必须有的字；`guess` 为 true 要先写「…可能在问：」，为 false 不能写；`cover` 是问 AI 的「覆盖」必须是哪种。这些关有一道没过，这题 0 分。
  - `feed` 是交给 AI 的提示词里必须带上的原文（查喂料，不影响分数）。
- `data/`：样本课 `lecture.jsonl`（44 分钟，`who` 是老师还是学生；装进来时照教室麦克风没分出学生那样，全记成「老师」）、会议 `meeting.jsonl`、面试 `interview.jsonl`、课件和读物每页的文字 `materials.json`。
- `paths.mjs`：每种题怎么走软件自己的代码。哪条线改了入口（比如问 AI 换了引擎），改这里对应的那个函数。
- `eval.mjs`：装样本、跑、判分；`engines.mjs`：引擎；`run.mjs`：命令行。
- `results/`：记下来的分数（基线和每次改完的）。

## 问 AI 新路（2026-11-26，借画布笔记 agent 的那一套）

`--ask agent`：问 AI 那 14 题走新路（`agent-path.ts`，和软件同一份课堂工具和提示词）。结果 `results/ask-agent-*.json`：DeepSeek（内置工具循环）三遍都是 14/14 过（总分 14、13.75、13.75），本机 Claude Code 14/14（13.42）；同一套题以前那一套 DeepSeek 三遍 11/14、Claude Code 12/14，A4、A11 以前每遍都错。
