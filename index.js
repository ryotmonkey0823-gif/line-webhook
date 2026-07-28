const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;
const CHANNEL_ACCESS_TOKEN = process.env.CHANNEL_ACCESS_TOKEN;

app.use(express.json());

app.get("/", (req, res) => {
  res.status(200).send("Webhook Server Running");
});

app.post("/webhook", async (req, res) => {
  console.log(JSON.stringify(req.body, null, 2));

  // LINEには先に正常応答を返す
  res.sendStatus(200);

  const events = req.body.events || [];

  for (const event of events) {
    try {
      if (
        event.type === "beacon" &&
        event.beacon &&
        event.beacon.type === "enter"
      ) {
        console.log("ビーコン範囲への進入を検知しました");
        console.log("HWID:", event.beacon.hwid);
        console.log("User ID:", event.source?.userId);

        await replyMessage(
          event.replyToken,
          "教室のビーコンを検知しました。現在の空き状況を確認します。"
        );
      }
    } catch (error) {
      console.error("イベント処理エラー:", error);
    }
  }
});

async function replyMessage(replyToken, text) {
  if (!CHANNEL_ACCESS_TOKEN) {
    throw new Error("CHANNEL_ACCESS_TOKENが設定されていません");
  }

  const response = await fetch(
    "https://api.line.me/v2/bot/message/reply",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}`,
      },
      body: JSON.stringify({
        replyToken: replyToken,
        messages: [
          {
            type: "text",
            text: text,
          },
        ],
      }),
    }
  );

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `LINE APIエラー: ${response.status} ${errorBody}`
    );
  }

  console.log("LINEメッセージの送信に成功しました");
}

app.listen(PORT, () => {
  console.log(`Server started on port ${PORT}`);
});