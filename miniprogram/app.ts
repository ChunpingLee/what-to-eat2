interface MiniProgramApp {
  globalData: { cloudEnvironment: string }
  onLaunch(this: MiniProgramApp): void
}

function checkForUpdates() {
  if (typeof wx.getUpdateManager !== 'function') return
  const updateManager = wx.getUpdateManager()
  updateManager.onUpdateReady(() => {
    void wx.showModal({
      title: '更新提示',
      content: '发现新版本，是否立即重启更新？',
      confirmText: '立即更新',
    }).then(res => {
      if (res.confirm) updateManager.applyUpdate()
    }).catch(() => undefined)
  })
}

App<MiniProgramApp>({
  globalData: {
    cloudEnvironment: 'cloud1-d9gwjmdaj73a7dc0d',
  },
  onLaunch(this: MiniProgramApp) {
    wx.cloud.init({ env: this.globalData.cloudEnvironment })
    checkForUpdates()
  },
})
