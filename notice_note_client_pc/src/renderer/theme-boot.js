// 启动画面预着色：首次绘制前把已存主题挂到 body，让下面的 --theme-* 令牌立刻生效。
// 独立成文件而不是内联 <script>，这样 index.html 的 CSP 就不需要放行 'unsafe-inline'。
// 不再自己维护深浅主题清单——配色全部交给主题块，新增主题不用改这里。
(function () {
  try {
    let saved = null;
    try {
      saved = localStorage.getItem("notice-note:interface-theme");
    } catch (error) {
      // localStorage 被禁用时忽略，退回默认主题
    }
    document.body.dataset.theme = saved || "paper";
  } catch (error) {
    // body 尚未就绪等异常都不该拦住启动
  }
})();