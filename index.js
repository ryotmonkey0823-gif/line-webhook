const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;

const CHANNEL_ACCESS_TOKEN = process.env.CHANNEL_ACCESS_TOKEN;

// 退出と判定するまでの時間
// 3分 = 3 × 60 × 1000ミリ秒
const EXIT_TIMEOUT_MS = 3 * 60 * 1000;

// 在室情報を一時保存する
// キー：HWID
// 値：その教室にいると推定される利用者のMap
const roomUsers = new Map();

app.use(express.json());

app.get("/", (req, res) => {
  res.status(200).send("Webhook Server Running");
});

/*
 * 現在サーバに保存されている在室状況を確認するためのURL
 *
 * 例：
 * https://line-webhook-lhc4.onrender.com/status
 */
app.get("/status", (req, res) => {
  removeExpiredUsers();

  const currentTime = Date.now();
  const result = {};

  for (const [hwid, users] of roomUsers.entries()) {
    result[hwid] = {
      estimatedUserCount: users.size,
      users: Array.from(users.entries()).map(([userId, data]) => ({
        userId,
        lastEventType: data.lastEventType,
        lastSeen: new Date(data.lastSeen).toISOString(),
        elapsedSeconds: Math.floor(
          (currentTime - data.lastSeen) / 1000
        ),
      })),
    };
  }

  res.status(200).json({
    exitTimeoutMinutes: EXIT_TIMEOUT_MS / 60 / 1000,
    rooms: result,
  });
});

app.post("/webhook", async (req, res) => {
  console.log("Webhookを受信しました");
  console.log(JSON.stringify(req.body, null, 2));

  // LINEには先に正常応答を返す
  res.sendStatus(200);

  const events = req.body.events || [];

  for (const event of events) {
    try {
      if (event.type !== "beacon" || !event.beacon) {
        continue;
      }

      const beaconType = event.beacon.type;
      const hwid = event.beacon.hwid;
      const userId = event.source?.userId;

      // enterとstayだけを処理する
      if (beaconType !== "enter" && beaconType !== "stay") {
        console.log(`対象外のBeaconイベントです: ${beaconType}`);
        continue;
      }

      if (!hwid || !userId) {
        console.log("HWIDまたはUser IDを取得できませんでした");
        continue;
      }

      // 在室情報を登録または更新
      updateRoomUser(hwid, userId, beaconType);

      const userCount = getActiveUserCount(hwid);

      console.log("Beaconイベントを受信しました");
      console.log("イベント:", beaconType);
      console.log("HWID:", hwid);
      console.log("User ID:", userId);
      console.log("推定在室人数:", userCount);

      /*
       * enterのときだけLINEへ返信する。
       * stayのたびに返信すると通知が何度も届くため、
       * stayでは最終受信時刻の更新だけを行う。
       */
      if (beaconType === "enter") {
        await replyMessage(
          event.replyToken,
          [
            "教室のビーコンを検知しました。",
            `現在の推定利用者数：${userCount}人`,
            "在室情報をサーバに記録しました。",
          ].join("\n")
        );
      }
    } catch (error) {
      console.error("イベント処理エラー:", error);
    }
  }
});

/**
 * 利用者の最終受信時刻を保存する
 */
function updateRoomUser(hwid, userId, eventType) {
  if (!roomUsers.has(hwid)) {
    roomUsers.set(hwid, new Map());
  }

  const users = roomUsers.get(hwid);

  users.set(userId, {
    lastSeen: Date.now(),
    lastEventType: eventType,
  });
}

/**
 * 3分以上イベントを受信していない利用者を削除する
 */
function removeExpiredUsers() {
  const currentTime = Date.now();

  for (const [hwid, users] of roomUsers.entries()) {
    for (const [userId, data] of users.entries()) {
      const elapsedTime = currentTime - data.lastSeen;

      if (elapsedTime >= EXIT_TIMEOUT_MS) {
        users.delete(userId);

        console.log("退出と推定しました");
        console.log("HWID:", hwid);
        console.log("User ID:", userId);
        console.log(
          "最終受信:",
          new Date(data.lastSeen).toISOString()
        );
      }
    }

    // 利用者が0人になった教室はMapから削除する
    if (users.size === 0) {
      roomUsers.delete(hwid);
      console.log(`HWID ${hwid} の推定在室人数は0人です`);
    }
  }
}

/**
 * 指定したHWIDの推定在室人数を取得する
 */
function getActiveUserCount(hwid) {
  removeExpiredUsers();

  const users = roomUsers.get(hwid);

  if (!users) {
    return 0;
  }

  return users.size;
}

/**
 * LINEへ返信する
 */
async function replyMessage(replyToken, text) {
  if (!CHANNEL_ACCESS_TOKEN) {
    throw new Error(
      "CHANNEL_ACCESS_TOKENが設定されていません"
    );
  }

  if (!replyToken) {
    throw new Error("replyTokenを取得できませんでした");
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
        replyToken,
        messages: [
          {
            type: "text",
            text,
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

// 30秒ごとに退出者がいないか確認する
setInterval(() => {
  removeExpiredUsers();
}, 30 * 1000);

app.listen(PORT, () => {
  console.log(`Server started on port ${PORT}`);
  console.log(
    `退出判定時間：${EXIT_TIMEOUT_MS / 60 / 1000}分`
  );
});