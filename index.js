const express = require("express");

code = r'''const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;

const CHANNEL_ACCESS_TOKEN = process.env.CHANNEL_ACCESS_TOKEN;

// ========================================
// 教室・Beacon設定
// ========================================

// 実際に使用しているBeaconのHWIDに合わせて変更してください。
const BEACON_HWID = "01902bb125";

const CLASSROOM = {
  id: "ZEMI",
  name: "ゼミ教室",
  hwid: BEACON_HWID,
};

// 最後のenter・stayイベントから3分経過したら退出と推定する。
const EXIT_TIMEOUT_MS = 3 * 60 * 1000;

// 在室情報をサーバーのメモリに一時保存する。
// Map<HWID, Map<userId, { lastSeen, lastEventType }>>
const roomUsers = new Map();

app.use(express.json());

app.get("/", (req, res) => {
  res.status(200).send("Webhook Server Running");
});

/**
 * 現在の推定在室状況を確認するためのURL。
 * 例：https://あなたのRenderのURL/status
 */
app.get("/status", (req, res) => {
  removeExpiredUsers();

  const currentTime = Date.now();
  const rooms = {};

  for (const [hwid, users] of roomUsers.entries()) {
    rooms[hwid] = {
      estimatedUserCount: users.size,
      users: Array.from(users.entries()).map(([userId, data]) => ({
        userId,
        lastEventType: data.lastEventType,
        lastSeen: new Date(data.lastSeen).toISOString(),
        elapsedSeconds: Math.floor((currentTime - data.lastSeen) / 1000),
      })),
    };
  }

  res.status(200).json({
    classroom: CLASSROOM,
    exitTimeoutMinutes: EXIT_TIMEOUT_MS / 60 / 1000,
    rooms,
  });
});

app.post("/webhook", async (req, res) => {
  console.log("Webhookを受信しました");
  console.log(JSON.stringify(req.body, null, 2));

  // LINEへ先に200を返す。
  res.sendStatus(200);

  const events = req.body.events || [];

  for (const event of events) {
    try {
      // リッチメニューまたは手入力によるテキストメッセージ
      if (
        event.type === "message" &&
        event.message &&
        event.message.type === "text"
      ) {
        await handleTextMessage(event);
        continue;
      }

      // LINE Simple Beaconイベント
      if (event.type === "beacon" && event.beacon) {
        await handleBeaconEvent(event);
        continue;
      }

      console.log(`対象外のイベントです: ${event.type}`);
    } catch (error) {
      console.error("イベント処理エラー:", error);
    }
  }
});

/**
 * リッチメニューまたは手入力された文字を処理する。
 *
 * リッチメニューの設定：
 * A：教室の空き状況
 * B：使い方
 */
async function handleTextMessage(event) {
  const receivedText = event.message.text.trim();

  console.log("テキストメッセージを受信しました");
  console.log("受信内容:", receivedText);

  // リッチメニューA
  if (receivedText === "教室の空き状況") {
    const userCount = getActiveUserCount(CLASSROOM.hwid);
    const status = userCount > 0 ? "利用中です" : "空いています";

    const message = [
      CLASSROOM.name,
      "",
      `現在の状態：${status}`,
      `推定利用者数：${userCount}人`,
      "",
      userCount > 0
        ? "3分以内にBeaconイベントを受信しています。"
        : "3分以内にBeaconイベントを受信していません。",
    ].join("\n");

    await replyMessage(event.replyToken, message);
    return;
  }

  // リッチメニューB
  if (receivedText === "使い方") {
    const message = [
      "【使い方】",
      "",
      "1. リッチメニューの「教室の空き状況」を押します。",
      `2. ${CLASSROOM.name}の推定利用状況が表示されます。`,
      "",
      "Beaconを検知した利用者がいる場合は「利用中」、",
      "3分以内に検知記録がない場合は「空いています」と表示します。",
    ].join("\n");

    await replyMessage(event.replyToken, message);
    return;
  }

  await replyMessage(
    event.replyToken,
    [
      "入力内容を確認できませんでした。",
      "",
      "リッチメニューから",
      "「教室の空き状況」または「使い方」を選択してください。",
    ].join("\n")
  );
}

/**
 * Beaconのenter・stayイベントを処理する。
 */
async function handleBeaconEvent(event) {
  const beaconType = event.beacon.type;
  const hwid = event.beacon.hwid;
  const userId = event.source && event.source.userId;

  if (beaconType !== "enter" && beaconType !== "stay") {
    console.log(`対象外のBeaconイベントです: ${beaconType}`);
    return;
  }

  if (!hwid || !userId) {
    console.log("HWIDまたはUser IDを取得できませんでした");
    return;
  }

  if (hwid !== CLASSROOM.hwid) {
    console.log(`未登録のHWIDです: ${hwid}`);
    return;
  }

  updateRoomUser(hwid, userId, beaconType);

  const userCount = getActiveUserCount(hwid);

  console.log("Beaconイベントを受信しました");
  console.log("教室:", CLASSROOM.name);
  console.log("イベント:", beaconType);
  console.log("HWID:", hwid);
  console.log("User ID:", userId);
  console.log("推定在室人数:", userCount);

  // stayのたびに通知すると何度も届くため、enterのときだけ返信する。
  if (beaconType === "enter") {
    await replyMessage(
      event.replyToken,
      [
        `${CLASSROOM.name}のビーコンを検知しました。`,
        `現在の推定利用者数：${userCount}人`,
        "在室情報をサーバーに記録しました。",
      ].join("\n")
    );
  }
}

/**
 * 利用者の最終受信時刻を登録・更新する。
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
 * 最終受信から3分以上経過した利用者を退出扱いにする。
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
        console.log("最終受信:", new Date(data.lastSeen).toISOString());
      }
    }

    if (users.size === 0) {
      roomUsers.delete(hwid);
      console.log(`HWID ${hwid} の推定在室人数は0人です`);
    }
  }
}

/**
 * 指定したHWIDの推定在室人数を取得する。
 */
function getActiveUserCount(hwid) {
  removeExpiredUsers();

  const users = roomUsers.get(hwid);
  return users ? users.size : 0;
}

/**
 * LINE Messaging APIで返信する。
 */
async function replyMessage(replyToken, text) {
  if (!CHANNEL_ACCESS_TOKEN) {
    throw new Error("CHANNEL_ACCESS_TOKENが設定されていません");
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

// 30秒ごとに退出者がいないか確認する。
setInterval(removeExpiredUsers, 30 * 1000);

app.listen(PORT, () => {
  console.log(`Server started on port ${PORT}`);
  console.log(`対象教室：${CLASSROOM.name}`);
  console.log(`Beacon HWID：${CLASSROOM.hwid}`);
  console.log(
    `退出判定時間：${EXIT_TIMEOUT_MS / 60 / 1000}分`
  );
});
'''

path = Path("/mnt/data/index.js")
path.write_text(code, encoding="utf-8")
print(f"作成しました: {path}")
