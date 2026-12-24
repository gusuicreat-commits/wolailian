#!/bin/zsh
# 双击就能打开沃来练。关掉这个窗口，沃来练也就关了。
cd "${0:A:h}" || exit 1
# 第一次打开，或者更新后多了要装的东西
[ node_modules/.package-lock.json -nt package-lock.json ] || npm ci || { echo "安装没成功，请检查网络后再双击一次。"; read -k1; exit 1; }
[ -f .env ] || cp .env.example .env
grep -q '^OPENAI_API_KEY=.' .env || echo "还没填 OpenAI 官方密钥：能看录像、做关卡、看成绩，但不能和顾客对话。\n填写的地方：这个文件夹里的 .env 文件，OPENAI_API_KEY= 后面。"
base=$(grep '^MODEL_BASE_URL=.' .env | cut -d= -f2-)
curl -s --noproxy '*' -m 2 -o /dev/null "${base:-http://127.0.0.1:3425/v1}/models" || echo "magpie 还没打开：现在不能打分、看录像和做关卡。打开 magpie 就行，不用重新启动沃来练。"
npm run -s build > /dev/null || { echo "打包没成功，请把上面的报错发给 Claude。"; read -k1; exit 1; }
# 用 Chrome 打开
(sleep 2; open -a 'Google Chrome' http://127.0.0.1:8787 2>/dev/null || open http://127.0.0.1:8787) &
npm run -s server
echo "这个窗口可以关了。如果上面写着 EADDRINUSE，说明别的程序占了沃来练要用的位置，请把它发给 Claude。"
read -k1
