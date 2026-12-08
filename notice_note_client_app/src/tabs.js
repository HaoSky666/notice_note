// 底部 Tab 导航与启动 wiring（经典脚本，最后加载）。
// 笔记 Tab 沿用 app.js 的列表/详情；日记/记忆各一个面板，提醒日历是日记页里弹出的浮层。
// 返回键优先消费：日历浮层 → 关设置面板 → 非笔记 Tab 回笔记 → 交给 app.js 的导航逻辑。
const NoticeNoteTabs = (() => {
  'use strict';

  const TAB_NAMES = ['notes', 'review', 'memory'];
  let activeTab = 'notes';

  function getPanels() {
    return {
      notes: document.querySelector('#contentPanel'),
      review: document.querySelector('#reviewPanel'),
      memory: document.querySelector('#memoryPanel')
    };
  }

  function renderActive() {
    if (activeTab === 'review') {
      rvRender();
    } else if (activeTab === 'memory') {
      memRender();
    }
  }

  function syncPanelVisibility() {
    const panels = getPanels();
    for (const tab of TAB_NAMES) {
      if (panels[tab]) {
        panels[tab].hidden = tab !== activeTab;
      }
    }
    // 非笔记 Tab 下详情页必须收起，否则会盖在当前 Tab 上面
    const noteDetailPanel = document.querySelector('#noteDetailPanel');
    if (noteDetailPanel) {
      noteDetailPanel.hidden = true;
    }
  }

  function switchTab(name) {
    if (!TAB_NAMES.includes(name)) {
      return;
    }
    // 记忆 Tab：每次点进来都重新取题。上一题已经评过（停在结果面）就翻篇，
    // 否则切走再回来还是刚才那条结果，看着像没刷新。
    if (name === 'memory') {
      memEnterTab();
    }
    activeTab = name;
    // 切 Tab 时把「⋯」菜单收掉，免得回来还挂在半空
    closeViewMenu();
    // app.js 的 showContentPanel() 读这个标记：后台刷新不能把笔记列表顶到别的 Tab 前面
    document.body.dataset.activeTab = name;
    syncPanelVisibility();
    document.querySelectorAll('#tabBar .tab-item').forEach((button) => {
      const selected = button.dataset.tab === name;
      button.classList.toggle('is-active', selected);
      if (selected) {
        button.setAttribute('aria-current', 'page');
      } else {
        button.removeAttribute('aria-current');
      }
    });
    renderActive();
    window.scrollTo({ top: 0 });
  }

  // 回到前台时的兜底：只对齐非笔记 Tab 的面板显隐，不重绘、不滚动。
  // 笔记 Tab 的「列表 ↔ 详情」由 app.js 自己管，这里不能插手（会把详情页收起）。
  function restoreActivePanel() {
    if (activeTab === 'notes') {
      return;
    }
    syncPanelVisibility();
  }

  // 返回 true 表示本次返回键已被消费
  function handleBack() {
    const calendarSheet = document.querySelector('#calendarSheet');
    if (calendarSheet && !calendarSheet.hidden) {
      calClose();
      return true;
    }
    const dialog = document.querySelector('#msettingsDialog');
    if (dialog?.open) {
      dialog.close();
      return true;
    }
    const progress = document.querySelector('#syncProgress');
    if (progress && !progress.hidden) {
      progress.hidden = true;
      return true;
    }
    if (activeTab !== 'notes') {
      switchTab('notes');
      return true;
    }
    return false;
  }

  // 从日历/回顾打开笔记：切回笔记 Tab 再进详情，并记住来源 Tab。
  // 详情页的「返回」与系统返回键据此回到原 Tab，而不是一律落回笔记列表。
  // fromCalendar = 从提醒日历浮层点进来的，返回时要把浮层重新打开。
  function openNoteFromTab(noteId, options = {}) {
    const originTab = activeTab;
    const fromCalendar = Boolean(options.fromCalendar);
    switchTab('notes');
    openNote(noteId, { originTab, originCalendar: fromCalendar }).catch((error) => {
      // 顶部状态行已拆掉，错误统一走底部浮条（app.js 的 showToast）
      showToast(error.message || '读取本地文件失败');
    });
  }

  function boot() {
    document.body.dataset.activeTab = activeTab;
    document.querySelectorAll('#tabBar .tab-item').forEach((button) => {
      button.addEventListener('click', () => switchTab(button.dataset.tab));
    });
    // 同步：已配对就直接同步，没配对跳到设置里填 IP / 配对码
    const runSyncAction = () => {
      if (NoticeNoteStore.getConnection()) {
        msetRunSync();
      } else {
        msetOpen();
      }
    };
    document.querySelector('#syncButton')?.addEventListener('click', runSyncAction);
    document.querySelector('#msettingsButton')?.addEventListener('click', msetOpen);

    // 文件夹页右上角的「⋯」：同步 / 设置两个入口
    const viewMoreButton = document.querySelector('#viewMoreButton');
    const viewMoreMenu = document.querySelector('#viewMoreMenu');
    viewMoreButton?.addEventListener('click', (event) => {
      // 不然冒泡到 document 的外部点击监听，刚展开就收起
      event.stopPropagation();
      toggleViewMenu();
    });
    viewMoreMenu?.addEventListener('click', (event) => {
      const item = event.target.closest('[data-view-action]');
      if (!item) {
        return;
      }
      closeViewMenu();
      if (item.dataset.viewAction === 'sync') {
        runSyncAction();
      } else if (item.dataset.viewAction === 'settings') {
        msetOpen();
      }
    });
    document.addEventListener('click', (event) => {
      if (!viewMoreMenu || viewMoreMenu.hidden) {
        return;
      }
      if (viewMoreMenu.contains(event.target) || event.target === viewMoreButton) {
        return;
      }
      closeViewMenu();
    });
    // 同步/导入落库后刷新当前非笔记 Tab
    window.addEventListener('nn-library-changed', () => {
      if (activeTab !== 'notes') {
        renderActive();
      }
    });
    // 从后台切回来：app.js 的 resumeMobileSession 会重新 loadLibrary，
    // 其中 showContentPanel() 已被 Tab 守卫拦住；这里再对齐一次，防止别的路径改了 hidden。
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        restoreActivePanel();
      }
    });
    window.addEventListener('focus', restoreActivePanel);
  }

  boot();

  const api = {
    switchTab,
    handleBack,
    openNoteFromTab,
    getActive: () => activeTab
  };
  // 经典脚本顶层的 const 只进全局词法环境，不会变成 window 属性。
  // app.js 里用的是 window.NoticeNoteTabs?.xxx（返回键、详情页返回来源 Tab），
  // 不显式挂一次，那些调用全是 undefined。
  window.NoticeNoteTabs = api;
  return api;
})();