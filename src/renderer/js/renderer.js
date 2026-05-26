const pendingInput = document.getElementById('pendingFolder');
const backupInput = document.getElementById('backupFolder');
const saveBtn = document.getElementById('saveBtn');
const selectPendingBtn = document.getElementById('selectPendingBtn');
const selectBackupBtn = document.getElementById('selectBackupBtn');
const logContainer = document.getElementById('logContainer');
const gestureStatusDot = document.getElementById('gestureStatusDot');
const gestureStatusText = document.getElementById('gestureStatusText');
const rustStatusDot = document.getElementById('rustStatusDot');
const rustStatusText = document.getElementById('rustStatusText');
const thresholdSlider = document.getElementById('thresholdSlider');
const thresholdValue = document.getElementById('thresholdValue');
const customGesturesList = document.getElementById('customGesturesList');
const addGestureBtn = document.getElementById('addGestureBtn');
const recordingModal = document.getElementById('recordingModal');
const modalTitle = document.getElementById('modalTitle');
const gestureNameInput = document.getElementById('gestureNameInput');
const gestureActionSelect = document.getElementById('gestureActionSelect');
const targetFolderGroup = document.getElementById('targetFolderGroup');
const targetFolderInput = document.getElementById('targetFolderInput');
const selectTargetBtn = document.getElementById('selectTargetBtn');
const recordingIndicator = document.getElementById('recordingIndicator');
const recordingText = document.getElementById('recordingText');
const templateCountNum = document.getElementById('templateCountNum');
const startRecordBtn = document.getElementById('startRecordBtn');
const stopRecordBtn = document.getElementById('stopRecordBtn');
const saveGestureBtn = document.getElementById('saveGestureBtn');
const cancelModalBtn = document.getElementById('cancelModalBtn');

let currentConfig = null;
let isRecording = false;
let recordingTemplates = [];
let editingGestureId = null;

const ACTION_LABELS = {
  move: '移动',
  copy: '复制',
  compress_move: '压缩并移动',
  delete: '删除',
};

function formatTime(iso) {
  const d = new Date(iso);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

function addLog(title, body, isError = false) {
  const entry = document.createElement('div');
  entry.className = 'log-entry' + (isError ? ' error' : '');
  entry.innerHTML = `
    <div class="log-title">${title}</div>
    <div class="log-body">${body}</div>
  `;
  logContainer.insertBefore(entry, logContainer.firstChild);

  while (logContainer.children.length > 20) {
    logContainer.removeChild(logContainer.lastChild);
  }
}

function renderCustomGestures() {
  const gestures = currentConfig?.customGestures || [];
  if (gestures.length === 0) {
    customGesturesList.innerHTML = '<div class="empty-state">还没有自定义手势，点击下方按钮添加</div>';
    return;
  }

  const html = gestures.map(g => `
    <div class="gesture-list-item" data-id="${g.id}">
      <div class="gesture-list-info">
        <div class="gesture-list-name">${escapeHtml(g.name)}</div>
        <div class="gesture-list-meta">
          <span class="gesture-tag">${ACTION_LABELS[g.action] || g.action}</span>
          <span>模板: ${g.templates?.length || 0} 个</span>
          ${g.targetFolder ? `<span>→ ${escapeHtml(pathBasename(g.targetFolder))}</span>` : ''}
        </div>
      </div>
      <div class="gesture-list-actions">
        <button class="btn-secondary" onclick="editGesture('${g.id}')">编辑</button>
        <button class="btn-danger" onclick="deleteGesture('${g.id}')">删除</button>
      </div>
    </div>
  `).join('');
  customGesturesList.innerHTML = html;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function pathBasename(p) {
  if (!p) return '';
  const parts = p.split(/[/\\]/);
  return parts[parts.length - 1] || p;
}

async function loadConfig() {
  currentConfig = await window.api.getConfig();
  if (currentConfig) {
    pendingInput.value = currentConfig.pendingFolder || '';
    backupInput.value = currentConfig.backupFolder || '';
    thresholdSlider.value = currentConfig.dtwThreshold || 4000;
    thresholdValue.textContent = currentConfig.dtwThreshold || 4000;

    if (currentConfig.gestureEnabled) {
      gestureStatusDot.classList.remove('off');
      gestureStatusText.textContent = '手势识别：运行中';
    } else {
      gestureStatusDot.classList.add('off');
      gestureStatusText.textContent = '手势识别：已禁用';
    }

    renderCustomGestures();
  }

  setTimeout(() => {
    rustStatusDot.classList.remove('yellow');
    rustStatusText.textContent = 'Rust 模块：已加载';
  }, 500);
}

function openModal(editData = null) {
  editingGestureId = editData?.id || null;
  recordingTemplates = [];
  isRecording = false;

  modalTitle.textContent = editData ? '编辑手势' : '添加新手势';
  gestureNameInput.value = editData?.name || '';
  gestureActionSelect.value = editData?.action || 'move';
  targetFolderInput.value = editData?.targetFolder || currentConfig?.archiveFolder || '';
  templateCountNum.textContent = editData?.templates?.length || 0;
  recordingTemplates = editData?.templates || [];

  updateActionVisibility();
  updateModalButtons();

  recordingModal.style.display = 'flex';
  gestureNameInput.focus();
}

function closeModal() {
  if (isRecording) {
    window.api.cancelRecording();
  }
  isRecording = false;
  recordingTemplates = [];
  editingGestureId = null;
  recordingModal.style.display = 'none';
  recordingIndicator.style.display = 'none';
}

function updateActionVisibility() {
  const action = gestureActionSelect.value;
  if (action === 'delete') {
    targetFolderGroup.style.display = 'none';
  } else {
    targetFolderGroup.style.display = 'block';
  }
}

function updateModalButtons() {
  if (isRecording) {
    startRecordBtn.style.display = 'none';
    stopRecordBtn.style.display = 'inline-block';
    saveGestureBtn.style.display = 'none';
    recordingIndicator.style.display = 'flex';
  } else {
    startRecordBtn.style.display = 'inline-block';
    stopRecordBtn.style.display = 'none';
    recordingIndicator.style.display = 'none';
    if (recordingTemplates.length >= 3 || (editingGestureId && recordingTemplates.length > 0)) {
      saveGestureBtn.style.display = 'inline-block';
    } else {
      saveGestureBtn.style.display = 'none';
    }
  }
  templateCountNum.textContent = recordingTemplates.length;
}

async function startRecording() {
  const name = gestureNameInput.value.trim();
  if (!name) {
    alert('请先输入手势名称');
    gestureNameInput.focus();
    return;
  }

  const action = gestureActionSelect.value;
  const targetFolder = targetFolderInput.value.trim();
  if (action !== 'delete' && !targetFolder) {
    alert('请选择目标文件夹');
    targetFolderInput.focus();
    return;
  }

  isRecording = true;
  recordingText.textContent = '录制中... 请重复 3 次目标手势';
  updateModalButtons();

  await window.api.startRecording({
    name,
    action,
    targetFolder,
  });
}

async function stopRecording() {
  isRecording = false;
  const result = await window.api.stopRecording();
  if (result?.templates) {
    recordingTemplates = [...recordingTemplates, ...result.templates].slice(0, 5);
  }
  updateModalButtons();
}

async function saveGesture() {
  const name = gestureNameInput.value.trim();
  const action = gestureActionSelect.value;
  const targetFolder = action !== 'delete' ? targetFolderInput.value.trim() : '';

  if (!name) {
    alert('请输入手势名称');
    return;
  }
  if (recordingTemplates.length === 0) {
    alert('请至少录制一个手势模板');
    return;
  }
  if (action !== 'delete' && !targetFolder) {
    alert('请选择目标文件夹');
    return;
  }

  const data = {
    id: editingGestureId || ('gesture_' + Date.now()),
    name,
    action,
    targetFolder,
    templates: recordingTemplates,
  };

  const result = await window.api.saveGesture(data);
  if (result?.success) {
    currentConfig.customGestures = result.allGestures;
    renderCustomGestures();
    closeModal();
    addLog('手势已保存', name);
  } else {
    alert('保存失败: ' + (result?.error || '未知错误'));
  }
}

window.editGesture = async function(id) {
  const gesture = (currentConfig?.customGestures || []).find(g => g.id === id);
  if (gesture) {
    openModal(gesture);
  }
};

window.deleteGesture = async function(id) {
  const gesture = (currentConfig?.customGestures || []).find(g => g.id === id);
  if (!gesture) return;

  if (!confirm(`确定要删除手势「${gesture.name}」吗？`)) return;

  const result = await window.api.deleteGesture(id);
  if (result?.success) {
    currentConfig.customGestures = result.allGestures;
    renderCustomGestures();
    addLog('手势已删除', gesture.name);
  }
};

saveBtn.addEventListener('click', async () => {
  const newConfig = {
    pendingFolder: pendingInput.value.trim(),
    backupFolder: backupInput.value.trim(),
    gestureEnabled: currentConfig?.gestureEnabled ?? true,
  };
  const result = await window.api.updateConfig(newConfig);
  currentConfig = result;
  addLog('设置已保存', '目标文件夹已更新');
});

selectPendingBtn.addEventListener('click', () => {
  const val = prompt('请输入待处理文件夹路径：', pendingInput.value);
  if (val !== null) {
    pendingInput.value = val;
  }
});

selectBackupBtn.addEventListener('click', () => {
  const val = prompt('请输入备份文件夹路径：', backupInput.value);
  if (val !== null) {
    backupInput.value = val;
  }
});

selectTargetBtn.addEventListener('click', () => {
  const val = prompt('请输入目标文件夹路径：', targetFolderInput.value);
  if (val !== null) {
    targetFolderInput.value = val;
  }
});

addGestureBtn.addEventListener('click', () => {
  openModal();
});

gestureActionSelect.addEventListener('change', updateActionVisibility);

startRecordBtn.addEventListener('click', startRecording);
stopRecordBtn.addEventListener('click', stopRecording);
saveGestureBtn.addEventListener('click', saveGesture);
cancelModalBtn.addEventListener('click', closeModal);

thresholdSlider.addEventListener('input', async () => {
  const val = parseInt(thresholdSlider.value);
  thresholdValue.textContent = val;
});

thresholdSlider.addEventListener('change', async () => {
  const val = parseInt(thresholdSlider.value);
  await window.api.updateThreshold(val);
  currentConfig.dtwThreshold = val;
});

recordingModal.addEventListener('click', (e) => {
  if (e.target === recordingModal) {
    closeModal();
  }
});

window.api.onConfigUpdate((config) => {
  currentConfig = config;
  pendingInput.value = config.pendingFolder || '';
  backupInput.value = config.backupFolder || '';
  thresholdSlider.value = config.dtwThreshold || 4000;
  thresholdValue.textContent = config.dtwThreshold || 4000;
  renderCustomGestures();
});

window.api.onGestureLog((data) => {
  const t = formatTime(data.time);
  const isError = data.title.includes('失败') || data.title.includes('未');
  addLog(`${t} ${data.title}`, data.body, isError);
});

window.api.onRecordingProgress((data) => {
  templateCountNum.textContent = recordingTemplates.length + data.count;
});

loadConfig();
