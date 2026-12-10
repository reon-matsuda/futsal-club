// GASを「ウェブアプリ」としてデプロイしたときのURL（…/exec で終わるもの）
// ※ GAS側を「新しいデプロイ」で作り直すとURLが変わるので、更新は「デプロイを管理 → 編集 → 新バージョン」で行う
window.APP_CONFIG = {
  // 通知（OneSignal）のアプリID。公開しても問題ない「宛先」の番号（送信に使うAPIキーはGAS側にだけ保存）
  ONESIGNAL_APP_ID: '805be437-256b-43b9-9e40-0278ab12dd6f',
  ONESIGNAL_SAFARI_WEB_ID: 'web.onesignal.auto.195e7e66-9dea-4e11-b56c-b4a654da5ab7',
  GAS_URL: 'https://script.google.com/macros/s/AKfycbyfhKwrF0LNt4e1SenxawhxaJlEwx37lFbcQQKpJaFu4IJ5j3MhUmlwk4cL7LBP8Gc/exec',
};
