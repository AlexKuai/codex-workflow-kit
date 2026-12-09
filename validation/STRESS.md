# 离线压力测试

在仓库根目录运行以下命令。每轮启动一个新的 Node 测试进程，用例使用临时目录，无需 Codex 登录或安装第三方依赖。

```sh
node validation/stress.mjs
node validation/stress.mjs writer-race 5
node validation/stress.mjs "validation/store.test.mjs::session bindings;validation/lock-wait.test.mjs::" 2
```

第一个命令依次运行全部预置用例，每例 20 次。第二个命令仅运行写入竞争，共 5 次。第三个命令自选两组测试，空模式运行该文件的全部测试。第一个参数可取 `all`、预置用例名或以分号分隔的测试文件与正则模式；第二个参数须为正整数。推送到 `stress/**` 分支会在三种系统上运行所有预置用例。

| 用例 | 每轮核对的结果 |
| --- | --- |
| `lock-wait` | 等待锁的进程在原持有者提交后读到前一次修改，并完成自己的写入。[锁等待回归](lock-wait.test.mjs) |
| `writer-race` | 两个进程为同一工作区的不同任务同时申请写入，恰有一个成功。[写入竞争回归](store.test.mjs) |
| `launch-drift` | 预检后修改项目文件，Kit 在派发子进程前发现漂移并拒绝运行。[派发前漂移回归](launch-snapshot.test.mjs) |

工作流进入默认分支后，在 GitHub **Actions → 离线压力测试 → Run workflow** 选择平台、用例和次数。平台可选 Windows、Ubuntu、macOS 或全部，托管运行器使用 Node 22。也可使用以下命令。[压力工作流](../.github/workflows/stress.yml) · [GitHub 手动运行条件](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

```sh
gh workflow run stress.yml -f os=ubuntu-latest -f scenario=writer-race -f repeat=20
```

失败时，日志中的 `FAIL` 行给出平台、Node 版本、用例、轮次、测试文件和测试名，随后显示该轮的原始输出。其余轮次继续执行。结束时日志和 GitHub 运行摘要按用例列出通过次数、总次数和失败轮次。用例被改名或跳过也会导致压力任务失败。

## 本地实测

2026-12-09 在 Windows x64、Node 22.22.0 运行 `node validation/stress.mjs`，三个用例各通过 20/20，共 60/60。首次提交此工作流的 PR 期间，GitHub 要求工作流先进入默认分支才能手动触发。常规 PR 检查仍按三平台 × Node 20/22 运行。[常规 CI](../.github/workflows/test.yml)
