const ICONS = {
  success: '✓',
  error: '✕',
  warn: '!',
  info: 'i'
}

Component({
  data: {
    visible: false,
    mode: 'toast',
    type: 'info',
    icon: 'i',
    title: '',
    desc: '',
    confirmText: '确定',
    cancelText: '取消',
    danger: false
  },
  lifetimes: {
    detached() {
      this._clearTimer()
    }
  },
  methods: {
    _clearTimer() {
      if (this._timer) {
        clearTimeout(this._timer)
        this._timer = null
      }
    },

    /** 通用展示：{ type, title, desc, duration } */
    show(options) {
      const opts = options || {}
      const type = opts.type || 'info'
      this._clearTimer()
      this.setData({
        visible: true,
        mode: 'toast',
        type,
        icon: ICONS[type] || 'i',
        title: opts.title || '',
        desc: opts.desc || ''
      })
      this._timer = setTimeout(() => {
        this._timer = null
        this.setData({ visible: false })
      }, opts.duration || 2200)
    },

    hide() {
      this._clearTimer()
      this.setData({ visible: false })
    },

    success(title, desc) {
      this.show({ type: 'success', title, desc })
    },

    error(title, desc) {
      this.show({ type: 'error', title, desc })
    },

    warn(title, desc) {
      this.show({ type: 'warn', title, desc })
    },

    info(title, desc) {
      this.show({ type: 'info', title, desc })
    },

    /** 确认弹窗，返回 Promise<boolean> */
    confirm(options) {
      const opts = options || {}
      this._clearTimer()
      return new Promise(resolve => {
        this._resolve = resolve
        this.setData({
          visible: true,
          mode: 'dialog',
          title: opts.title || '提示',
          desc: opts.desc || '',
          confirmText: opts.confirmText || '确定',
          cancelText: opts.cancelText || '取消',
          danger: !!opts.danger
        })
      })
    },

    onConfirm() {
      this._finish(true)
    },

    onCancel() {
      this._finish(false)
    },

    _finish(result) {
      const resolve = this._resolve
      this._resolve = null
      this.setData({ visible: false })
      if (resolve) resolve(result)
    },

    noop() {}
  }
})
