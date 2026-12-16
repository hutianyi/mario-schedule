# Mario Schedule

Plan a child's evening routine on a Mac or iPad. Mario Schedule is a local-first web app that turns chores, dinner, and playtime into a shared plan with a pixel runner, live time estimates, and a finish flag. A TV can show the same progress on a read-only dashboard.

[Releases](https://github.com/hutianyi/mario-schedule/releases) · [Changelog](CHANGELOG.md) · [详细规则](项目说明与开发记录.md) · [MIT License](LICENSE)

## Start on your Mac

You need **macOS** and **Python 3.9+**. The server uses the Python standard library.

1. Download or clone the repository. In Finder, double-click **启动 Mario Schedule.command** to start the background server and open the planner. To keep the startup output in view, run the following in Terminal from the repository folder:

   ```sh
   python3 server.py --open
   ```

2. On the host Mac, open [the local planner](http://127.0.0.1:8767/). On an iPad, join the same home Wi‑Fi and open the LAN address from the latest startup entry in `data/server.log` in Safari.
3. Select **开始计划**. Set the evening end time, confirm the tasks for tonight, then reorder or add tasks. Select **开始做任务** when you're ready to start tracking actual time.

## Plan and follow the evening

- Choose which routine tasks to include, drag cards into order, and add your own tasks.
- See time conflicts before starting and updated estimates for game time and free time as tasks finish.
- Follow progress on the pixel timeline. The operating device plays the feedback sounds, and the parent manages rewards.
- On Mac or iPad, undo a task completion within 15 seconds, including the final task. The TV dashboard updates to show the restored progress.
- On a TV connected to the same network, open the same LAN address with `/tv` appended in TV Bro. The silent dashboard refreshes every four seconds with the current task, elapsed time, next task, and progress.

## Completion history

Select **完成记录** on the planner to see a daily heatmap for the past year and your current streak. A date lights up when all scheduled tasks are marked complete by its deadline. Days without a plan break the streak. Select a date to see its deadline and actual completion time.

## Local data and network

Keep the host Mac on while using the planner. After restarting the Mac, start the server again. Plans, defaults, and completion records are stored on the host, by default at `data/schedule.json`. The service has no login and is intended for a trusted home network.

## 中文说明

这是给孩子和家长用的家庭晚间计划网页。Mac 负责运行服务；Mac 和同一家庭 Wi‑Fi 的 iPad 可以安排任务和记录进度，电视则可用 TV Bro 打开同一局域网地址并加上 `/tv` 查看静音看板。界面为中文。完整任务与奖励规则见 [项目说明](项目说明与开发记录.md)，历次更新见 [更新日志](CHANGELOG.md)。
