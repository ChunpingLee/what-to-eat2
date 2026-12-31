interface WxLocation {
  latitude: number
  longitude: number
}

interface WxChooseLocation extends WxLocation {
  name: string
  address: string
}

interface WxCloudCallResult<T> {
  result: T
}

interface WxUpdateManager {
  onCheckForUpdate?(callback: (res: { hasUpdate: boolean }) => void): void
  onUpdateReady(callback: () => void): void
  onUpdateFailed?(callback: () => void): void
  applyUpdate(): void
}

interface WxAccountInfo {
  miniProgram?: {
    appId?: string
    envVersion?: 'develop' | 'trial' | 'release' | string
    version?: string
  }
}

declare const wx: {
  getLocation(options: {
    type: 'gcj02'
    success(result: WxLocation): void
    fail(error: unknown): void
  }): void
  chooseLocation(options: {
    success(result: WxChooseLocation): void
    fail(error: unknown): void
  }): void
  showToast(options: { title: string; icon: 'none' }): void
  showModal(options: {
    title: string
    content: string
    showCancel?: boolean
    confirmText?: string
    confirmColor?: string
  }): Promise<{ confirm: boolean; cancel: boolean }>
  getUpdateManager?(): WxUpdateManager
  getAccountInfoSync?(): WxAccountInfo
  reLaunch(options: { url: string }): void
  switchTab(options: { url: string }): void
  navigateTo(options: { url: string; fail?(error: unknown): void }): void
  getStorageSync(key: string): unknown
  setStorageSync(key: string, data: unknown): void
  removeStorageSync(key: string): void
  setNavigationBarColor(options: {
    frontColor: '#000000' | '#ffffff'
    backgroundColor: string
    animation?: {
      duration?: number
      timingFunc?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut'
    }
  }): void
  makePhoneCall(options: {
    phoneNumber: string
    fail?(error: unknown): void
  }): void
  openLocation(options: {
    latitude: number
    longitude: number
    name?: string
    address?: string
    scale?: number
  }): void
  previewImage(options: {
    urls: string[]
    current?: string
    fail?(error: unknown): void
  }): void
  setClipboardData(options: {
    data: string
    success?(): void
    fail?(error: unknown): void
  }): void
  getClipboardData(options: {
    success?(result: { data: string }): void
    fail?(error: unknown): void
  }): void
  showActionSheet(options: {
    itemList: string[]
    success?(result: { tapIndex: number }): void
    fail?(error: unknown): void
  }): void
  vibrateShort?(options: {
    type?: 'heavy' | 'medium' | 'light'
    fail?(error: unknown): void
  }): void
  chooseMedia(options: {
    count?: number
    mediaType?: Array<'image' | 'video'>
    sourceType?: Array<'album' | 'camera'>
    sizeType?: Array<'original' | 'compressed'>
    success?(result: { tempFiles: Array<{ tempFilePath: string; size: number }> }): void
    fail?(error: unknown): void
  }): void
  compressImage(options: {
    src: string
    quality?: number
    compressedWidth?: number
    success?(result: { tempFilePath: string }): void
    fail?(error: unknown): void
  }): void
  cloud: {
    DYNAMIC_CURRENT_ENV: string
    init(options: { env: string }): void
    callFunction<T>(options: { name: string; data: unknown }): Promise<WxCloudCallResult<T>>
    uploadFile(options: { cloudPath: string; filePath: string }): Promise<{ fileID: string }>
  }
}

interface MiniProgramShareMessage {
  title: string
  path: string
}

declare function App<T>(options: T): void
declare function Page<T>(options: Omit<T, 'setData'>): void
declare function Component<T>(options: unknown): void
