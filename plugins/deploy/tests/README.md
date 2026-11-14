# 真实 SSH 回归

常规原生测试不连接网络。带 `real_ssh` 名称的集成测试单独忽略，需要显式执行。仅使用本机隔离的 OpenSSH 端点和一次性测试密钥，不使用业务服务器或用户生产凭据。

参考服务配置（替换 fixture 目录与测试用户名）：

```text
Port 22379
ListenAddress 127.0.0.1
HostKey /tmp/lumo-deploy-ssh-fixture/host
PidFile /tmp/lumo-deploy-ssh-fixture/sshd.pid
AuthorizedKeysFile /tmp/lumo-deploy-ssh-fixture/client.pub
StrictModes no
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
AllowUsers <测试用户>
Subsystem sftp internal-sftp
```

生成测试 host/client ed25519 密钥后，用 `/usr/sbin/sshd -D -e -f <配置路径>` 启动测试端点，执行：

```sh
LUMO_DEPLOY_TEST_KEY=/tmp/lumo-deploy-ssh-fixture/client LUMO_DEPLOY_TEST_PORT=22379 cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml deployment::tests::real_ssh --lib -- --ignored
```

覆盖主机指纹获取、私钥认证、stdout/stderr、失败退出码、commandId 幂等、会话隔离、SFTP 二进制上传下载、取消、超时及主机指纹变化拒绝连接。测试在独立临时目录创建文件并清理；结束后停止测试 sshd 并清理一次性密钥。

浏览器测试使用可控桥接模拟状态，以验证表单、原生对话框内下拉选择、服务器编辑不回填凭据、环境绑定、任务失败/重试/取消、浅深主题和 390px 布局。原生 SSH 测试验证实际网络和文件行为，二者覆盖范围不同。

真实客户端桥接验收（使用同一隔离 SSH 端点）：

```sh
LUMO_DEPLOY_TEST_KEY=/tmp/lumo-deploy-ssh-fixture/client LUMO_DEPLOY_TEST_PORT=22379 node plugins/deploy/tests/native.mjs
```

脚本构建独立标识的原生 WebKit 验收窗口，使用实际 PluginHost、CSP nonce 和 Tauri 命令，验证连接、环境绑定与 SSH 执行。验收结束清理一次性项目和应用实例；不替换用户现有配置。原生验收构建会暂时将 debug 可执行文件的内嵌页面换成验收页面，结束后应使用正常 Tauri 构建恢复标准客户端（本轮已执行）。
