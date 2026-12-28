// ==UserScript==
// @name         MaaPetit 好星友市集桥接
// @namespace    https://github.com/architect9331/MaaPetit
// @version      1.0.0
// @description  在好星友市集页面一键复制商店商品与今日菜价，供 MaaPetit 聚合站导入。登录态只留在你的浏览器。
// @match        *://act.mihoyo.com/planet/event/*market*/*
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  function findRoot() {
    for (const el of w.document.querySelectorAll('*')) {
      if (el.__vue__) { let v = el.__vue__; while (v.$parent) v = v.$parent; return v; }
    }
    return null;
  }
  function collect() {
    const root = findRoot();
    const st = root && root.$store && root.$store.state;
    if (!st) return { error: '页面状态未就绪，请等待市集加载完成后重试' };
    if (!st.isLogin) return { error: '请先在市集页面登录米哈游通行证' };
    const items = (st.goodsList || []).slice(0, 50).map(g => ({
      id: String(g.id), name: String(g.name), categoryL1: typeof g.categoryL1 === 'number' ? g.categoryL1 : undefined,
    }));
    const veg = (st.priceList || []).slice(0, 50).map(p => ({
      id: String(p.id), crop: String(p.name), price: Number(p.price),
      pct: typeof p.priceMultiplier === 'number' ? p.priceMultiplier : undefined,
    }));
    return {
      source: 'hyg_wet_market',
      version: 1,
      captured_at: Date.now(),
      region: (st.user && st.user.region) || '',
      timezone: typeof st.timezone === 'number' ? st.timezone : 8,
      identity: {
        starCode: (st.visitCode && st.visitCode.code) || '',
        uid: String((st.user && st.user.uid) || ''),
        nickname: String((st.user && st.user.nickname) || ''),
      },
      shop: { refresh_end_at: Number(st.goodsEndAt) || 0, next_refresh_at: Number(st.goodsEndAt) || 0, items },
      vegetables: { refresh_end_at: Number(st.cropEndAt) || 0, next_refresh_at: Number(st.nextRefreshAt) || Number(st.cropEndAt) || 0, items: veg },
    };
  }
  GM_registerMenuCommand('复制市集数据到剪贴板（MaaPetit）', () => {
    const data = collect();
    if (data.error) { w.alert(data.error); return; }
    GM_setClipboard(JSON.stringify(data), 'text');
    w.alert(`已复制：商店 ${data.shop.items.length} 件 / 菜价 ${data.vegetables.items.length} 条。回到 MaaPetit 发布对话框点击「从好星友市集导入」。`);
  });
})();
