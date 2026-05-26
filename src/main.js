const { app, BrowserWindow, ipcMain, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execSync, spawnSync } = require('child_process');

let mainWindow = null;
let fileOps = null;

const configPath = path.join(app.getPath('userData'), 'config.json');

const defaultConfig = {
  pendingFolder: path.join(os.homedir(), '待处理'),
  backupFolder: path.join(os.homedir(), '备份'),
  archiveFolder: path.join(os.homedir(), '归档'),
  gestureEnabled: true,
  customGestures: [],
  dtwThreshold: 4000,
};

function loadConfig() {
  try {
    if (fs.existsSync(configPath)) {
      return { ...defaultConfig, ...JSON.parse(fs.readFileSync(configPath, 'utf-8')) };
    }
  } catch (e) {}
  return { ...defaultConfig };
}

function saveConfig(config) {
  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  } catch (e) {
    console.error('保存配置失败:', e);
  }
}

let config = loadConfig();

function ensureFolders() {
  try {
    if (!fs.existsSync(config.pendingFolder)) {
      fs.mkdirSync(config.pendingFolder, { recursive: true });
    }
    if (!fs.existsSync(config.backupFolder)) {
      fs.mkdirSync(config.backupFolder, { recursive: true });
    }
    if (!fs.existsSync(config.archiveFolder)) {
      fs.mkdirSync(config.archiveFolder, { recursive: true });
    }
    if (config.customGestures && Array.isArray(config.customGestures)) {
      for (const g of config.customGestures) {
        if (g.targetFolder && !fs.existsSync(g.targetFolder)) {
          fs.mkdirSync(g.targetFolder, { recursive: true });
        }
      }
    }
  } catch (e) {
    console.error('创建文件夹失败:', e);
  }
}

ensureFolders();

function showNotification(title, body) {
  try {
    new Notification({ title, body }).show();
  } catch (e) {}
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gesture-log', { title, body, time: new Date().toISOString() });
  }
}

function getSelectedFileFromExplorer() {
  const { execSync } = require('child_process');
  try {
    const result = execSync(
      `powershell -NoProfile -NonInteractive -Command "
        $shell = New-Object -ComObject Shell.Application
        $windows = $shell.Windows()
        $explorer = $windows | Where-Object {
          $_.Name -eq '文件资源管理器' -or $_.Name -eq 'Windows Explorer' -or $_.Name -eq 'Explorer'
        } | Select-Object -First 1
        if ($explorer) {
          $items = $explorer.Document.SelectedItems()
          if ($items.Count -gt 0) {
            $item = $items.Item(0)
            Write-Output $item.Path
          }
        }
      "`,
      { encoding: 'utf-8', timeout: 2000 }
    ).trim();
    return result || null;
  } catch (e) {
    console.error('获取选中文件失败:', e);
    return null;
  }
}

function angleBetween(v1, v2) {
  const dot = v1.x * v2.x + v1.y * v2.y;
  const mag1 = Math.sqrt(v1.x * v1.x + v1.y * v1.y);
  const mag2 = Math.sqrt(v2.x * v2.x + v2.y * v2.y);
  if (mag1 < 1 || mag2 < 1) return 0;
  const cos = dot / (mag1 * mag2);
  return Math.acos(Math.max(-1, Math.min(1, cos)));
}

function distancePointToLine(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1) return Math.sqrt((p.x - a.x) ** 2 + (p.y - a.y) ** 2);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
}

function computeLinearRegression(points) {
  const n = points.length;
  if (n < 2) return { slope: 0, intercept: 0, r2: 0 };
  const sumX = points.reduce((s, p) => s + p.x, 0);
  const sumY = points.reduce((s, p) => s + p.y, 0);
  const sumXY = points.reduce((s, p) => s + p.x * p.y, 0);
  const sumX2 = points.reduce((s, p) => s + p.x * p.x, 0);
  const meanX = sumX / n;
  const meanY = sumY / n;
  const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
  const intercept = meanY - slope * meanX;
  const ssTot = points.reduce((s, p) => s + (p.y - meanY) ** 2, 0);
  const ssRes = points.reduce((s, p) => s + (p.y - (slope * p.x + intercept)) ** 2, 0);
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  return { slope, intercept, r2 };
}

function interpolatePoints(points, minCount = 15) {
  if (points.length >= minCount) return points;

  const result = [];
  const totalSegments = points.length - 1;
  const needed = minCount - points.length;
  const perSegment = Math.ceil(needed / totalSegments);

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    result.push({ x: a.x, y: a.y });

    for (let j = 1; j <= perSegment; j++) {
      const t = j / (perSegment + 1);
      result.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      });
    }
  }
  result.push({ x: points[points.length - 1].x, y: points[points.length - 1].y });

  return result.slice(0, minCount);
}

function recognizeLShape(points) {
  if (points.length < 5) return false;

  const start = points[0];
  const end = points[points.length - 1];

  const minIdx = Math.max(1, Math.floor(points.length * 0.2));
  const maxIdx = Math.min(points.length - 2, Math.floor(points.length * 0.8));

  let maxDist = 0;
  let cornerIdx = -1;
  for (let i = minIdx; i <= maxIdx; i++) {
    const d = distancePointToLine(points[i], start, end);
    if (d > maxDist) {
      maxDist = d;
      cornerIdx = i;
    }
  }

  if (cornerIdx < 1 || cornerIdx > points.length - 2) return false;

  const totalDist = Math.sqrt((end.x - start.x) ** 2 + (end.y - start.y) ** 2);
  if (totalDist < 60) return false;
  if (maxDist < totalDist * 0.3) return false;

  const seg1 = points.slice(0, cornerIdx + 1);
  const seg2 = points.slice(cornerIdx);

  const reg1 = computeLinearRegression(seg1);
  const reg2 = computeLinearRegression(seg2);

  if (reg1.r2 < 0.8 || reg2.r2 < 0.8) return false;

  const len1 = Math.sqrt(
    (seg1[seg1.length - 1].x - seg1[0].x) ** 2 +
      (seg1[seg1.length - 1].y - seg1[0].y) ** 2
  );
  const len2 = Math.sqrt(
    (seg2[seg2.length - 1].x - seg2[0].x) ** 2 +
      (seg2[seg2.length - 1].y - seg2[0].y) ** 2
  );

  if (len1 < 30 || len2 < 30) return false;

  const dir1 = {
    x: seg1[seg1.length - 1].x - seg1[0].x,
    y: seg1[seg1.length - 1].y - seg1[0].y,
  };
  const dir2 = {
    x: seg2[seg2.length - 1].x - seg2[0].x,
    y: seg2[seg2.length - 1].y - seg2[0].y,
  };

  const angle = angleBetween(dir1, dir2);
  const angleDeg = (angle * 180) / Math.PI;

  return angleDeg > 50 && angleDeg < 130;
}

function recognizeCShape(points) {
  if (points.length < 8) return false;

  const start = points[0];
  const end = points[points.length - 1];

  const openingDist = Math.sqrt((end.x - start.x) ** 2 + (end.y - start.y) ** 2);

  let totalPathLen = 0;
  for (let i = 1; i < points.length; i++) {
    totalPathLen += Math.sqrt(
      (points[i].x - points[i - 1].x) ** 2 + (points[i].y - points[i - 1].y) ** 2
    );
  }

  if (totalPathLen < 100) return false;
  if (openingDist > totalPathLen * 0.55) return false;

  let maxAngleChange = 0;
  const windowSize = Math.max(1, Math.floor(points.length / 8));
  for (let i = windowSize; i < points.length - windowSize; i++) {
    const v1 = {
      x: points[i].x - points[i - windowSize].x,
      y: points[i].y - points[i - windowSize].y,
    };
    const v2 = {
      x: points[i + windowSize].x - points[i].x,
      y: points[i + windowSize].y - points[i].y,
    };
    const a = angleBetween(v1, v2);
    const aDeg = (a * 180) / Math.PI;
    if (aDeg > maxAngleChange) maxAngleChange = aDeg;
  }

  if (maxAngleChange > 80) return false;

  let centroidX = 0, centroidY = 0;
  for (const p of points) {
    centroidX += p.x;
    centroidY += p.y;
  }
  centroidX /= points.length;
  centroidY /= points.length;

  const cross =
    (end.x - start.x) * (centroidY - start.y) -
    (end.y - start.y) * (centroidX - start.x);
  const arcSide = Math.sign(cross);

  if (Math.abs(cross) < 150) return false;

  let sameSideCount = 0;
  for (const p of points) {
    const c =
      (end.x - start.x) * (p.y - start.y) - (end.y - start.y) * (p.x - start.x);
    if (Math.sign(c) === arcSide) sameSideCount++;
  }
  const sameSideRatio = sameSideCount / points.length;
  return sameSideRatio > 0.7;
}

function recognizeGesture(rawPoints) {
  if (rawPoints.length < 3) return null;

  const points = interpolatePoints(rawPoints, 15);

  if (recognizeLShape(points)) return 'L';
  if (recognizeCShape(points)) return 'C';
  return null;
}

function normalizeGesture(points) {
  if (!points || points.length < 2) return points;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const width = maxX - minX || 1;
  const height = maxY - minY || 1;
  const scale = Math.max(width, height);

  const normalized = points.map(p => ({
    x: (p.x - minX) / scale,
    y: (p.y - minY) / scale,
  }));

  const n = normalized.length;
  let sumX = 0, sumY = 0;
  for (const p of normalized) {
    sumX += p.x;
    sumY += p.y;
  }
  const centerX = sumX / n;
  const centerY = sumY / n;

  return normalized.map(p => ({
    x: p.x - centerX,
    y: p.y - centerY,
  }));
}

function resamplePoints(points, n = 64) {
  if (!points || points.length < 2) return points;
  if (points.length === n) return points;

  let totalLen = 0;
  for (let i = 1; i < points.length; i++) {
    totalLen += Math.sqrt(
      (points[i].x - points[i - 1].x) ** 2 +
      (points[i].y - points[i - 1].y) ** 2
    );
  }

  const step = totalLen / (n - 1);
  const result = [{ x: points[0].x, y: points[0].y }];
  let prev = points[0];
  let acc = 0;

  for (let i = 1; i < points.length && result.length < n; i++) {
    const curr = points[i];
    const segLen = Math.sqrt(
      (curr.x - prev.x) ** 2 + (curr.y - prev.y) ** 2
    );

    while (acc + segLen >= step) {
      const t = (step - acc) / segLen;
      result.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      });
      acc = 0;
      prev = result[result.length - 1];
      segLen = Math.sqrt(
        (curr.x - prev.x) ** 2 + (curr.y - prev.y) ** 2
      );
    }
    acc += segLen;
    prev = curr;
  }

  while (result.length < n) {
    result.push({ x: points[points.length - 1].x, y: points[points.length - 1].y });
  }

  return result;
}

function dtwDistance(seq1, seq2) {
  const n = seq1.length;
  const m = seq2.length;
  const dtw = Array(n + 1).fill(null).map(() => Array(m + 1).fill(Infinity));
  dtw[0][0] = 0;

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = Math.sqrt(
        (seq1[i - 1].x - seq2[j - 1].x) ** 2 +
        (seq1[i - 1].y - seq2[j - 1].y) ** 2
      );
      dtw[i][j] = cost + Math.min(
        dtw[i - 1][j],
        dtw[i][j - 1],
        dtw[i - 1][j - 1]
      );
    }
  }

  return dtw[n][m];
}

function extractGestureFeatures(rawPoints) {
  if (!rawPoints || rawPoints.length < 3) return null;

  const interp = interpolatePoints(rawPoints, 15);
  const normalized = normalizeGesture(interp);
  return resamplePoints(normalized, 64);
}

function matchCustomGesture(rawPoints, customGestures, threshold = 4000) {
  const features = extractGestureFeatures(rawPoints);
  if (!features) return null;

  let bestMatch = null;
  let bestDistance = Infinity;

  for (const gesture of customGestures) {
    if (!gesture || !gesture.templates || gesture.templates.length === 0) continue;

    let minDist = Infinity;
    for (const template of gesture.templates) {
      if (!template || !template.points) continue;
      const dist = dtwDistance(features, template.points);
      if (dist < minDist) minDist = dist;
    }

    if (minDist < bestDistance && minDist < threshold) {
      bestDistance = minDist;
      bestMatch = gesture;
    }
  }

  return bestMatch ? { gesture: bestMatch, distance: bestDistance } : null;
}

async function executeCustomAction(gesture, sourceFile) {
  const { action, targetFolder } = gesture;

  if (!targetFolder) {
    throw new Error('未配置目标文件夹');
  }

  if (!fs.existsSync(targetFolder)) {
    fs.mkdirSync(targetFolder, { recursive: true });
  }

  switch (action) {
    case 'move': {
      if (!fileOps) throw new Error('Rust 模块未加载');
      await fileOps.moveFile(sourceFile, targetFolder);
      return { success: true, action: 'move', message: '已移动到 ' + path.basename(targetFolder) };
    }

    case 'copy': {
      if (!fileOps) throw new Error('Rust 模块未加载');
      await fileOps.copyFile(sourceFile, targetFolder);
      return { success: true, action: 'copy', message: '已复制到 ' + path.basename(targetFolder) };
    }

    case 'compress_move': {
      const fileName = path.basename(sourceFile);
      const baseName = path.basename(sourceFile, path.extname(sourceFile));
      const zipName = baseName + '.zip';
      const zipPath = path.join(targetFolder, zipName);

      let actualZipPath = zipPath;
      if (fs.existsSync(actualZipPath)) {
        const timestamp = Date.now();
        actualZipPath = path.join(targetFolder, `${baseName}_${timestamp}.zip`);
      }

      try {
        const sevenZipPath = path.join(__dirname, '..', '7z', '7za.exe');
        const zipCmd = fs.existsSync(sevenZipPath);
        if (zipCmd) {
          spawnSync(sevenZipPath, ['a', '-tzip', actualZipPath, sourceFile]);
        } else {
          const psScript = `
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [System.IO.Compression.ZipFile]::CreateFromDirectory('${sourceFile.replace(/'/g, "''")}', '${actualZipPath.replace(/'/g, "''")}')
          `;
          if (fs.statSync(sourceFile).isDirectory()) {
            execSync(`powershell -NoProfile -NonInteractive -Command "${psScript}"`);
          } else {
            const tempDir = path.join(os.tmpdir(), 'gesture_zip_' + Date.now());
            fs.mkdirSync(tempDir, { recursive: true });
            const destFile = path.join(tempDir, fileName);
            fs.copyFileSync(sourceFile, destFile);
            const psScript2 = `
              Add-Type -AssemblyName System.IO.Compression.FileSystem
              [System.IO.Compression.ZipFile]::CreateFromDirectory('${tempDir.replace(/'/g, "''")}', '${actualZipPath.replace(/'/g, "''")}')
            `;
            execSync(`powershell -NoProfile -NonInteractive -Command "${psScript2}"`);
            fs.rmSync(tempDir, { recursive: true, force: true });
          }
        }
        return { success: true, action: 'compress_move', message: '已压缩并移动到 ' + path.basename(targetFolder) };
      } catch (e) {
        throw new Error('压缩失败: ' + e.message);
      }
    }

    case 'delete': {
      fs.rmSync(sourceFile, { recursive: true, force: true });
      return { success: true, action: 'delete', message: '已删除' };
    }

    default:
      throw new Error('未知动作类型: ' + action);
  }
}

async function handleGesture(points) {
  if (recordingMode) {
    const features = extractGestureFeatures(points);
    if (features) {
      recordingBuffer.push({ points: features, createdAt: new Date().toISOString() });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('recording-progress', { count: recordingBuffer.length });
      }
    }
    return;
  }

  if (!config.gestureEnabled) return;

  const builtIn = recognizeGesture(points);

  const customMatch = (config.customGestures && config.customGestures.length > 0)
    ? matchCustomGesture(points, config.customGestures, config.dtwThreshold)
    : null;

  if (!builtIn && !customMatch) return;

  const selectedFile = getSelectedFileFromExplorer();
  if (!selectedFile) {
    showNotification('未检测到选中文件', '请先在文件资源管理器中选中一个文件');
    return;
  }

  if (builtIn) {
    if (!fileOps) {
      showNotification('系统未就绪', 'Rust 后端模块未加载');
      return;
    }

    if (builtIn === 'L') {
      try {
        const result = await fileOps.moveFile(selectedFile, config.pendingFolder);
        if (result) {
          const fileName = path.basename(selectedFile);
          showNotification('已移动到待处理', fileName);
        }
      } catch (e) {
        showNotification('移动失败', e.message || '未知错误');
      }
    } else if (builtIn === 'C') {
      try {
        const result = await fileOps.copyFile(selectedFile, config.backupFolder);
        if (result) {
          const fileName = path.basename(selectedFile);
          showNotification('已复制到备份', fileName);
        }
      } catch (e) {
        showNotification('复制失败', e.message || '未知错误');
      }
    }
  } else if (customMatch) {
    const { gesture, distance } = customMatch;
    try {
      const result = await executeCustomAction(gesture, selectedFile);
      if (result && result.success) {
        const fileName = path.basename(selectedFile);
        showNotification(`[${gesture.name}] ${result.message}`, fileName);
      }
    } catch (e) {
      showNotification(`${gesture.name} 失败`, e.message || '未知错误');
    }
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 620,
    height: 780,
    resizable: true,
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.send('config-update', config);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  try {
    const rustModulePath = path.join(
      __dirname,
      '..',
      'rust',
      'target',
      'release',
      process.platform === 'win32' ? 'file_ops.dll' : 'libfile_ops.so'
    );
    if (fs.existsSync(rustModulePath)) {
      fileOps = require(rustModulePath);
      console.log('Rust 模块加载成功');
    } else {
      console.warn('Rust 模块未找到，请先运行 npm run build:rust');
    }
  } catch (e) {
    console.error('加载 Rust 模块失败:', e);
  }

  if (fileOps && fileOps.startMouseHook) {
    fileOps.startMouseHook((err, points) => {
      if (err) {
        console.error('Rust 回调错误:', err);
        return;
      }
      handleGesture(points);
    });
    console.log('鼠标钩子已启动');
  }

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (fileOps && fileOps.stopMouseHook) {
    try {
      fileOps.stopMouseHook();
    } catch (e) {}
  }
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('get-config', () => {
  return config;
});

ipcMain.handle('update-config', (_event, newConfig) => {
  config = { ...config, ...newConfig };
  saveConfig(config);
  ensureFolders();
  return config;
});

ipcMain.handle('test-gesture', (_event, points) => {
  const builtIn = recognizeGesture(points);
  if (builtIn) return { type: 'builtin', result: builtIn };

  if (config.customGestures && config.customGestures.length > 0) {
    const match = matchCustomGesture(points, config.customGestures, config.dtwThreshold);
    if (match) return { type: 'custom', result: match.gesture.name, distance: match.distance };
  }
  return { type: 'none', result: null };
});

let recordingMode = false;
let recordingBuffer = [];
let recordingConfig = null;

ipcMain.handle('start-recording', (_event, gestureConfig) => {
  recordingMode = true;
  recordingBuffer = [];
  recordingConfig = gestureConfig;
  return { success: true };
});

ipcMain.handle('stop-recording', () => {
  recordingMode = false;
  const result = recordingBuffer.slice();
  recordingBuffer = [];
  return { success: true, templates: result };
});

ipcMain.handle('cancel-recording', () => {
  recordingMode = false;
  recordingBuffer = [];
  recordingConfig = null;
  return { success: true };
});

ipcMain.handle('process-gesture-template', (_event, rawPoints) => {
  const features = extractGestureFeatures(rawPoints);
  if (!features) return { success: false, error: '轨迹点不足' };
  return { success: true, points: features };
});

ipcMain.handle('save-gesture', (_event, gestureData) => {
  try {
    const newGesture = {
      id: gestureData.id || 'gesture_' + Date.now(),
      name: gestureData.name,
      action: gestureData.action,
      targetFolder: gestureData.targetFolder,
      templates: gestureData.templates || [],
      createdAt: new Date().toISOString(),
    };

    if (!config.customGestures) config.customGestures = [];

    const existingIdx = config.customGestures.findIndex(g => g.id === newGesture.id);
    if (existingIdx >= 0) {
      config.customGestures[existingIdx] = newGesture;
    } else {
      config.customGestures.push(newGesture);
    }

    saveConfig(config);
    ensureFolders();
    return { success: true, gesture: newGesture, allGestures: config.customGestures };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('delete-gesture', (_event, gestureId) => {
  try {
    if (!config.customGestures) return { success: false };
    config.customGestures = config.customGestures.filter(g => g.id !== gestureId);
    saveConfig(config);
    return { success: true, allGestures: config.customGestures };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('update-dtw-threshold', (_event, threshold) => {
  config.dtwThreshold = threshold;
  saveConfig(config);
  return { success: true, threshold: config.dtwThreshold };
});

ipcMain.handle('match-gesture', (_event, points) => {
  if (!config.customGestures || config.customGestures.length === 0) {
    return { match: null };
  }
  const result = matchCustomGesture(points, config.customGestures, config.dtwThreshold);
  return { match: result };
});

ipcMain.handle('get-selected-file', () => {
  return getSelectedFileFromExplorer();
});

ipcMain.handle('move-file', async (_event, source, destDir) => {
  if (fileOps && fileOps.moveFile) {
    return await fileOps.moveFile(source, destDir);
  }
  return false;
});

ipcMain.handle('copy-file', async (_event, source, destDir) => {
  if (fileOps && fileOps.copyFile) {
    return await fileOps.copyFile(source, destDir);
  }
  return false;
});
