# 一棒一方

这是一个可稳定部署的网页游戏站点版本。

和原来相比：
- 棋盘、规则、人机、本地双人都保持不变。
- 私人房间联机默认走你自己部署的网站服务，更适合长期稳定使用。
- PeerJS 前端脚本也随站点一起提供，减少外部 CDN 依赖。

## 本地运行

```bash
npm install
npm start
```

启动后访问：

```text
http://localhost:3000
```

健康检查：

```text
http://localhost:3000/health
```

## 稳定上线建议

推荐部署到支持 Node.js 长期开机的正式平台，例如：
- Render
- Railway
- Fly.io
- 自己的 Linux 或 Windows 云服务器

不要再用纯静态托管平台承载联机版，因为私人房间模式需要服务端的 PeerJS 信令能力。

## Render 上线

1. 把当前目录上传到一个 GitHub 仓库。
2. 登录 Render，点击 `New +` -> `Web Service`。
3. 连接你的 GitHub，并选择这个仓库。
4. Render 中使用以下配置：

```text
Runtime: Node
Build Command: npm install
Start Command: npm start
```

5. 等待首次部署完成。
6. 打开 Render 分配给你的域名，用两个不同设备访问即可联机。

如果你想让 Render 自动读取仓库里的配置文件，也可以直接保留项目中的 `render.yaml`。

## 部署方式

### 方式 1：直接部署 Node 服务

```bash
npm install
npm start
```

平台只要把对外端口指向 `PORT` 环境变量即可。

### 方式 2：Docker 部署

```bash
docker build -t yibangyifang .
docker run -p 3000:3000 yibangyifang
```

## 目录说明

- `index.html`：页面结构
- `styles.css`：样式
- `app.js`：游戏与联机逻辑
- `server.js`：正式部署用的 Node 服务
- `scripts/sync-peer-client.js`：安装依赖后自动同步 PeerJS 浏览器脚本

## 联机说明

- 网站建议使用 `https`
- 房主创建房间后，把房间号发给对方即可
- 如果一方短暂离开，房间仍会保留 3 分钟，期间可重连继续
