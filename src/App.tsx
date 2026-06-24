import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowCounterClockwise,
  CheckCircle,
  Gear,
  Image as ImageIcon,
  Info,
  Plus,
  Trash,
  UploadSimple,
  Warning,
  X,
  XCircle,
} from '@phosphor-icons/react'
import { motion, AnimatePresence } from 'motion/react'

type BackgroundMode = 'black' | 'transparent'

type Status = 'pass' | 'warn' | 'alarm'

interface DetectionSettings {
  /** 黑底取消阈值：亮度低于此值视为黑色背景（0-255） */
  blackCancelThreshold: number
  /** 透明底取消阈值：alpha 低于此值视为透明（0-255） */
  alphaCancelThreshold: number
  /** 通过/警告 分界（0-100） */
  warnThreshold: number
  /** 警告/报警 分界（0-100） */
  alarmThreshold: number
}

interface AnalysisResult {
  ratio: number
  detectedPixels: number
  totalPixels: number
  naturalWidth: number
  naturalHeight: number
  analysisWidth: number
  analysisHeight: number
  mode: BackgroundMode
  status: Status
}

interface BatchItem {
  id: string
  file: File
  previewUrl: string
  result?: AnalysisResult
  error?: string
  state: 'pending' | 'analyzing' | 'done' | 'error'
}

const DEFAULT_SETTINGS: DetectionSettings = {
  blackCancelThreshold: 30,
  alphaCancelThreshold: 10,
  warnThreshold: 10,
  alarmThreshold: 20,
}

const SETTINGS_KEY = 'pixel-tool-settings-v1'

const MAX_CANVAS_SIZE = 1200

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36).slice(4)
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}

function luma(r: number, g: number, b: number) {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

function getStatus(ratio: number, settings: DetectionSettings): Status {
  const percent = ratio * 100
  if (percent < settings.warnThreshold) return 'pass'
  if (percent < settings.alarmThreshold) return 'warn'
  return 'alarm'
}

function statusLabel(status: Status): string {
  switch (status) {
    case 'pass':
      return '通过'
    case 'warn':
      return '警告'
    case 'alarm':
      return '报警'
  }
}

function resizeToFit(width: number, height: number, max: number) {
  if (width <= max && height <= max) return { width, height }
  const scale = Math.min(max / width, max / height)
  return { width: Math.round(width * scale), height: Math.round(height * scale) }
}

function analyzeImage(file: File, mode: BackgroundMode, settings: DetectionSettings): Promise<AnalysisResult> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      const { width, height } = resizeToFit(img.naturalWidth, img.naturalHeight, MAX_CANVAS_SIZE)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) {
        reject(new Error('无法创建 canvas 上下文'))
        return
      }
      ctx.drawImage(img, 0, 0, width, height)
      const data = ctx.getImageData(0, 0, width, height).data

      let detectedPixels = 0
      const totalPixels = width * height

      if (mode === 'transparent') {
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] > settings.alphaCancelThreshold) {
            detectedPixels++
          }
        }
      } else {
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i]
          const g = data[i + 1]
          const b = data[i + 2]
          const a = data[i + 3]
          if (a > 0 && luma(r, g, b) > settings.blackCancelThreshold) {
            detectedPixels++
          }
        }
      }

      const ratio = totalPixels > 0 ? detectedPixels / totalPixels : 0
      resolve({
        ratio,
        detectedPixels,
        totalPixels,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        analysisWidth: width,
        analysisHeight: height,
        mode,
        status: getStatus(ratio, settings),
      })
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片加载失败'))
    }
    img.src = url
  })
}

function loadSettings(): DetectionSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return DEFAULT_SETTINGS
    const parsed = JSON.parse(raw) as Partial<DetectionSettings>
    return {
      blackCancelThreshold: clamp(parsed.blackCancelThreshold ?? DEFAULT_SETTINGS.blackCancelThreshold, 0, 255),
      alphaCancelThreshold: clamp(parsed.alphaCancelThreshold ?? DEFAULT_SETTINGS.alphaCancelThreshold, 0, 255),
      warnThreshold: clamp(parsed.warnThreshold ?? DEFAULT_SETTINGS.warnThreshold, 0, 100),
      alarmThreshold: clamp(parsed.alarmThreshold ?? DEFAULT_SETTINGS.alarmThreshold, 0, 100),
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

function saveSettings(settings: DetectionSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // ignore
  }
}

export default function App() {
  const [items, setItems] = useState<BatchItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [mode, setMode] = useState<BackgroundMode>('black')
  const [settings, setSettings] = useState<DetectionSettings>(() => loadSettings())
  const [isBatchAnalyzing, setIsBatchAnalyzing] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [draftSettings, setDraftSettings] = useState<DetectionSettings>(() => loadSettings())
  const fileInputRef = useRef<HTMLInputElement>(null)
  const skipInitialEffectRef = useRef(true)
  const itemsRef = useRef<BatchItem[]>([])

  useEffect(() => {
    itemsRef.current = items
  }, [items])

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedId) || items[0] || null,
    [items, selectedId]
  )

  // 打开设置时，用当前设置初始化 draft
  useEffect(() => {
    if (showSettings) {
      setDraftSettings(settings)
    }
  }, [showSettings, settings])

  const addFiles = (files: FileList | null) => {
    if (!files) return
    const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'))
    if (imageFiles.length === 0) return

    const newItems: BatchItem[] = imageFiles.map((file) => ({
      id: uid(),
      file,
      previewUrl: URL.createObjectURL(file),
      state: 'pending',
    }))

    setItems((prev) => [...prev, ...newItems])
    if (!selectedId) setSelectedId(newItems[0].id)

    analyzeItems(newItems)
  }

  const analyzeItems = useCallback(async (targetItems: BatchItem[]) => {
    setItems((prev) =>
      prev.map((item) =>
        targetItems.find((t) => t.id === item.id) ? { ...item, state: 'analyzing', error: undefined } : item
      )
    )
    setIsBatchAnalyzing(true)

    for (const target of targetItems) {
      try {
        const result = await analyzeImage(target.file, mode, settings)
        setItems((prev) =>
          prev.map((item) =>
            item.id === target.id ? { ...item, result, state: 'done', error: undefined } : item
          )
        )
      } catch (err) {
        setItems((prev) =>
          prev.map((item) =>
            item.id === target.id
              ? { ...item, state: 'error', error: err instanceof Error ? err.message : '分析失败' }
              : item
          )
        )
      }
    }

    setIsBatchAnalyzing(false)
  }, [mode, settings])

  const analyzeAll = useCallback(() => {
    if (items.length === 0) return
    analyzeItems(items)
  }, [items, analyzeItems])

  // 当设置或模式改变时，重新分析所有图片
  useEffect(() => {
    if (skipInitialEffectRef.current) {
      skipInitialEffectRef.current = false
      return
    }
    if (itemsRef.current.length === 0) return
    analyzeItems(itemsRef.current)
  }, [settings, mode, analyzeItems])

  const removeItem = (id: string) => {
    setItems((prev) => {
      const next = prev.filter((item) => {
        if (item.id === id) URL.revokeObjectURL(item.previewUrl)
        return item.id !== id
      })
      if (selectedId === id) {
        setSelectedId(next[0]?.id || null)
      }
      return next
    })
  }

  const clearAll = () => {
    items.forEach((item) => URL.revokeObjectURL(item.previewUrl))
    setItems([])
    setSelectedId(null)
  }

  const onInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(e.target.files)
    e.target.value = ''
  }

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragging(false)
    addFiles(e.dataTransfer.files)
  }

  const applySettings = () => {
    const next = {
      ...draftSettings,
      // 保证报警阈值合理：warn < alarm
      warnThreshold: Math.min(draftSettings.warnThreshold, draftSettings.alarmThreshold - 1),
      alarmThreshold: Math.max(draftSettings.alarmThreshold, draftSettings.warnThreshold + 1),
    }
    setSettings(next)
    saveSettings(next)
    setShowSettings(false)
  }

  const resetSettings = () => {
    setDraftSettings(DEFAULT_SETTINGS)
  }

  const summary = useMemo(() => {
    const done = items.filter((i) => i.state === 'done' && i.result)
    return {
      total: items.length,
      done: done.length,
      pass: done.filter((i) => i.result!.status === 'pass').length,
      warn: done.filter((i) => i.result!.status === 'warn').length,
      alarm: done.filter((i) => i.result!.status === 'alarm').length,
    }
  }, [items])

  const statusConfig = useMemo(() => {
    if (!selectedItem?.result) return null
    const status = selectedItem.result.status
    switch (status) {
      case 'pass':
        return {
          icon: <CheckCircle weight="fill" className="text-emerald-500" size={24} />,
          bg: 'bg-emerald-50',
          border: 'border-emerald-200',
          text: 'text-emerald-700',
          bar: 'bg-emerald-500',
        }
      case 'warn':
        return {
          icon: <Warning weight="fill" className="text-amber-500" size={24} />,
          bg: 'bg-amber-50',
          border: 'border-amber-200',
          text: 'text-amber-700',
          bar: 'bg-amber-500',
        }
      case 'alarm':
        return {
          icon: <XCircle weight="fill" className="text-red-500" size={24} />,
          bg: 'bg-red-50',
          border: 'border-red-200',
          text: 'text-red-700',
          bar: 'bg-red-500',
        }
    }
  }, [selectedItem])

  const SliderField = ({
    label,
    value,
    min,
    max,
    unit,
    onChange,
    description,
  }: {
    label: string
    value: number
    min: number
    max: number
    unit: string
    onChange: (value: number) => void
    description?: string
  }) => (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="text-sm font-medium text-slate-700">{label}</label>
        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
          {value}
          {unit}
        </span>
      </div>
      {description && <p className="text-xs text-slate-500">{description}</p>}
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full"
        aria-label={label}
      />
    </div>
  )

  return (
    <div className="min-h-screen bg-white text-slate-700">
      <main className="mx-auto max-w-7xl px-6 py-8 md:py-10">
        <header className="mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 md:text-3xl">
            像素占比检测工具
          </h1>
        </header>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_380px]">
          {/* Left: Image area */}
          <section className="flex min-h-[480px] flex-col rounded-2xl border border-slate-200 bg-slate-50/50 p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                <ImageIcon size={18} className="text-slate-400" />
                图片
                <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-600">
                  {items.length}
                </span>
              </div>
              {items.length > 0 && (
                <button
                  type="button"
                  onClick={clearAll}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 active:scale-[0.98]"
                >
                  <Trash size={16} />
                  清空
                </button>
              )}
            </div>

            {items.length === 0 ? (
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault()
                  setIsDragging(true)
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={onDrop}
                className={`group flex flex-1 cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 transition-all active:scale-[0.99] ${
                  isDragging
                    ? 'border-blue-500 bg-blue-50'
                    : 'border-slate-300 hover:border-slate-400'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={onInputChange}
                  className="hidden"
                />
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-white shadow-sm transition-transform group-hover:scale-105">
                  <UploadSimple size={28} className="text-slate-400" />
                </div>
                <p className="text-base font-medium text-slate-900">点击或拖拽图片至此处</p>
                <p className="mt-1 text-sm text-slate-500">支持批量上传 PNG、JPG、WebP、GIF</p>
              </div>
            ) : (
              <>
                <div
                  onDragOver={(e) => {
                    e.preventDefault()
                    setIsDragging(true)
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={onDrop}
                  className={`mb-4 cursor-pointer rounded-xl border-2 border-dashed py-4 text-center transition-all ${
                    isDragging
                      ? 'border-blue-500 bg-blue-50'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={onInputChange}
                    className="hidden"
                  />
                  <p className="text-sm font-medium text-slate-600">
                    <Plus size={16} className="mr-1 inline-block align-text-bottom" />
                    继续添加图片
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
                  <AnimatePresence>
                    {items.map((item) => {
                      const isSelected = selectedItem?.id === item.id
                      const badge =
                        item.state === 'done' && item.result
                          ? item.result.status
                          : item.state === 'error'
                            ? 'error'
                            : null
                      const badgeColor =
                        badge === 'pass'
                          ? 'bg-emerald-500 text-white'
                          : badge === 'warn'
                            ? 'bg-amber-500 text-white'
                            : badge === 'alarm'
                              ? 'bg-red-500 text-white'
                              : 'bg-slate-900 text-white'

                      return (
                        <motion.div
                          layout
                          initial={{ opacity: 0, scale: 0.95 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.95 }}
                          key={item.id}
                          onClick={() => setSelectedId(item.id)}
                          className={`group relative cursor-pointer overflow-hidden rounded-xl border bg-white shadow-sm transition-all active:scale-[0.98] ${
                            isSelected
                              ? 'border-blue-500 ring-2 ring-blue-100'
                              : 'border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div className="checkerboard aspect-square">
                            <img
                              src={item.previewUrl}
                              alt={item.file.name}
                              className="h-full w-full object-contain"
                            />
                          </div>

                          {item.state === 'analyzing' && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80">
                              <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-200 border-t-blue-500" />
                            </div>
                          )}

                          {badge && (
                            <div className={`absolute left-2 top-2 rounded-full px-2 py-0.5 text-xs font-medium ${badgeColor}`}>
                              {item.state === 'error'
                                ? '失败'
                                : `${(item.result!.ratio * 100).toFixed(1)}%`}
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              removeItem(item.id)
                            }}
                            className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-slate-500 opacity-0 shadow-sm transition-opacity hover:text-slate-900 group-hover:opacity-100"
                          >
                            <X size={14} />
                          </button>

                          <div className="truncate px-2 py-1.5 text-xs text-slate-600">
                            {item.file.name}
                          </div>
                        </motion.div>
                      )
                    })}
                  </AnimatePresence>
                </div>
              </>
            )}
          </section>

          {/* Right: Control panel */}
          <aside className="space-y-6 lg:sticky lg:top-8 lg:self-start">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                  <Info size={16} className="text-blue-500" />
                  检测设置
                </div>
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 active:scale-[0.98]"
                >
                  <Gear size={16} />
                  设置
                </button>
              </div>

              <div className="space-y-4">
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-xs text-slate-500">检测模式</div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setMode('black')}
                      className={`rounded-lg border px-3 py-2 text-sm font-medium transition-all active:scale-[0.98] ${
                        mode === 'black'
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      黑底
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode('transparent')}
                      className={`rounded-lg border px-3 py-2 text-sm font-medium transition-all active:scale-[0.98] ${
                        mode === 'transparent'
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      透明底
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-sm font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.98]"
                >
                  <UploadSimple size={18} />
                  上传图片
                </button>

                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={analyzeAll}
                    disabled={isBatchAnalyzing}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-2.5 text-sm font-medium text-slate-700 transition-all hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50"
                  >
                    <ArrowCounterClockwise size={18} />
                    {isBatchAnalyzing ? '分析中...' : '重新分析全部'}
                  </button>
                )}
              </div>
            </div>

            {summary.total > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="mb-3 text-sm font-medium text-slate-900">批量结果</div>
                <div className="grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-xl bg-emerald-50 p-3">
                    <div className="text-lg font-semibold text-emerald-700">{summary.pass}</div>
                    <div className="text-xs text-emerald-600">通过</div>
                  </div>
                  <div className="rounded-xl bg-amber-50 p-3">
                    <div className="text-lg font-semibold text-amber-700">{summary.warn}</div>
                    <div className="text-xs text-amber-600">警告</div>
                  </div>
                  <div className="rounded-xl bg-red-50 p-3">
                    <div className="text-lg font-semibold text-red-700">{summary.alarm}</div>
                    <div className="text-xs text-red-600">报警</div>
                  </div>
                </div>
                <div className="mt-3 text-xs text-slate-500">
                  已完成 {summary.done}/{summary.total} 张
                </div>
              </div>
            )}

            {selectedItem && (
              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <div className="border-b border-slate-100 px-5 py-3 text-sm font-medium text-slate-900">
                  选中结果
                </div>
                <div className="p-5">
                  {selectedItem.state === 'analyzing' && (
                    <div className="flex flex-col items-center py-6">
                      <div className="mb-3 h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-blue-500" />
                      <p className="text-sm text-slate-500">正在分析像素...</p>
                    </div>
                  )}

                  {selectedItem.state === 'error' && (
                    <div className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
                      {selectedItem.error}
                    </div>
                  )}

                  {selectedItem.result && statusConfig && (
                    <motion.div
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      key={selectedItem.id + selectedItem.result.ratio}
                    >
                      <div className="flex items-center gap-3">
                        {statusConfig.icon}
                        <div className={`text-lg font-semibold ${statusConfig.text}`}>
                          {statusLabel(selectedItem.result.status)}
                        </div>
                      </div>

                      <div className="mt-4">
                        <div className="flex items-baseline gap-2">
                          <span className="text-5xl font-semibold tracking-tight text-slate-900">
                            {(selectedItem.result.ratio * 100).toFixed(2)}
                          </span>
                          <span className="text-xl text-slate-500">%</span>
                        </div>
                        <p className="mt-1 text-sm text-slate-500">
                          {selectedItem.result.mode === 'transparent'
                            ? '非透明像素占比'
                            : '非黑色像素占比'}
                        </p>
                      </div>

                      <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${Math.min(selectedItem.result.ratio * 100, 100)}%` }}
                          transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
                          className={`h-full rounded-full ${statusConfig.bar}`}
                        />
                      </div>

                      <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-xs text-slate-500">检测像素</div>
                          <div className="mt-1 font-medium text-slate-900">
                            {selectedItem.result.detectedPixels.toLocaleString('zh-CN')}
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-xs text-slate-500">总像素</div>
                          <div className="mt-1 font-medium text-slate-900">
                            {selectedItem.result.totalPixels.toLocaleString('zh-CN')}
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-xs text-slate-500">原始分辨率</div>
                          <div className="mt-1 font-medium text-slate-900">
                            {selectedItem.result.naturalWidth} × {selectedItem.result.naturalHeight}
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-xs text-slate-500">分析分辨率</div>
                          <div className="mt-1 font-medium text-slate-900">
                            {selectedItem.result.analysisWidth} × {selectedItem.result.analysisHeight}
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-xs text-slate-500">取消阈值</div>
                          <div className="mt-1 font-medium text-slate-900">
                            {selectedItem.result.mode === 'transparent'
                              ? `α ≤ ${settings.alphaCancelThreshold}`
                              : `亮度 ≤ ${settings.blackCancelThreshold}`}
                          </div>
                        </div>
                        <div className="rounded-xl bg-slate-50 p-3">
                          <div className="text-xs text-slate-500">当前判定</div>
                          <div className="mt-1 font-medium text-slate-900">
                            {selectedItem.result.mode === 'transparent' ? '透明底' : '黑底'}
                          </div>
                        </div>
                      </div>

                      <div className="mt-4 text-xs text-slate-400">
                        判定规则：小于 {settings.warnThreshold}% 为通过，{settings.warnThreshold}% - {settings.alarmThreshold}% 为警告，大于 {settings.alarmThreshold}% 为报警。
                      </div>
                    </motion.div>
                  )}
                </div>
              </div>
            )}

            {!selectedItem && items.length === 0 && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-8 text-center text-sm text-slate-500">
                在左侧上传图片后，结果将显示在这里
              </div>
            )}
          </aside>
        </div>

        <footer className="mt-12 text-center text-xs text-slate-400">
          本地分析，图片不会上传至服务器。
        </footer>
      </main>

      {/* Settings Modal */}
      <AnimatePresence>
        {showSettings && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm"
            onClick={() => setShowSettings(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-6 flex items-center justify-between">
                <div className="flex items-center gap-2 text-lg font-semibold text-slate-900">
                  <Gear size={20} className="text-blue-500" />
                  高级设置
                </div>
                <button
                  type="button"
                  onClick={() => setShowSettings(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="space-y-6">
                <div className="space-y-3 rounded-xl bg-slate-50 p-4">
                  <div className="text-sm font-semibold text-slate-900">取消阈值</div>
                  <p className="text-xs text-slate-500">
                    被判定为背景的像素阈值，低于该值会被取消（不计入占比）。
                  </p>
                  <SliderField
                    label="黑底亮度阈值"
                    value={draftSettings.blackCancelThreshold}
                    min={0}
                    max={100}
                    unit=""
                    description="亮度低于此值的像素会被视为黑色背景。"
                    onChange={(v) => setDraftSettings((s) => ({ ...s, blackCancelThreshold: v }))}
                  />
                  <SliderField
                    label="透明底 alpha 阈值"
                    value={draftSettings.alphaCancelThreshold}
                    min={0}
                    max={255}
                    unit=""
                    description="alpha 低于此值的像素会被视为透明。"
                    onChange={(v) => setDraftSettings((s) => ({ ...s, alphaCancelThreshold: v }))}
                  />
                </div>

                <div className="space-y-3 rounded-xl bg-slate-50 p-4">
                  <div className="text-sm font-semibold text-slate-900">报警阈值</div>
                  <p className="text-xs text-slate-500">
                    非背景像素占比达到以下阈值时，分别给出警告或报警。
                  </p>
                  <SliderField
                    label="通过 / 警告 分界"
                    value={draftSettings.warnThreshold}
                    min={0}
                    max={99}
                    unit="%"
                    description="占比达到此值从通过变为警告。"
                    onChange={(v) => setDraftSettings((s) => ({ ...s, warnThreshold: v }))}
                  />
                  <SliderField
                    label="警告 / 报警 分界"
                    value={draftSettings.alarmThreshold}
                    min={1}
                    max={100}
                    unit="%"
                    description="占比达到此值从警告变为报警。"
                    onChange={(v) => setDraftSettings((s) => ({ ...s, alarmThreshold: v }))}
                  />
                </div>
              </div>

              <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                <button
                  type="button"
                  onClick={resetSettings}
                  className="flex flex-1 items-center justify-center rounded-xl border border-slate-200 bg-white py-2.5 text-sm font-medium text-slate-700 transition-all hover:bg-slate-50 active:scale-[0.98]"
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  onClick={applySettings}
                  className="flex flex-1 items-center justify-center rounded-xl bg-slate-900 py-2.5 text-sm font-medium text-white transition-all hover:bg-slate-800 active:scale-[0.98]"
                >
                  保存设置
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
