const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    // Stub speech/media APIs to avoid headless hangs
    window.speechSynthesis = { speak: () => {}, cancel: () => {}, getVoices: () => [] };
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: () => Promise.reject() }, configurable: true });
  });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
});

test('1. 페이지 로드: 한국어 타이틀과 3패널 레이아웃', async ({ page }) => {
  await expect(page).toHaveTitle(/학부모 면담/);
  await expect(page.locator('.header-title')).toContainText('학부모 면담 시간표 생성기');
  await expect(page.getByTestId('panel-settings')).toBeVisible();
  await expect(page.getByTestId('panel-grid')).toBeVisible();
  await expect(page.getByTestId('panel-students')).toBeVisible();
  await expect(page.getByTestId('grid-placeholder')).toBeVisible();
});

test('2. 날짜 추가 및 시간표 생성', async ({ page }) => {
  // Use helper to generate schedule programmatically
  await page.evaluate(() => {
    window.__generateSchedule(['2026-07-01'], '13:00', '14:00', 15);
  });

  await expect(page.getByTestId('time-table-wrapper')).toBeVisible();
  await expect(page.getByTestId('grid-placeholder')).not.toBeVisible();

  // 4 slots: 13:00, 13:15, 13:30, 13:45
  const slots = page.locator('.slot-cell');
  await expect(slots).toHaveCount(4);
});

test('3. 학생 추가 및 목록 확인', async ({ page }) => {
  const input = page.getByTestId('student-add-input');
  const addBtn = page.getByTestId('btn-add-student');

  await input.fill('1 김민준');
  await addBtn.click();

  await input.fill('2 이수현');
  await addBtn.click();

  await input.fill('3 박지호');
  await addBtn.click();

  await expect(page.getByTestId('stat-total')).toHaveText('3');
  await expect(page.getByTestId('stat-unassigned')).toHaveText('3');
  await expect(page.locator('.student-card')).toHaveCount(3);
});

test('4. 학생 배정: selectStudent 헬퍼 + 슬롯 클릭', async ({ page }) => {
  await page.evaluate(() => {
    window.__generateSchedule(['2026-07-01'], '13:00', '13:30', 15);
    window.__setState({
      students: [{ id: 'ts1', number: 1, name: '김민준' }]
    });
  });

  // Select student via helper
  await page.evaluate(() => window.__selectStudent('ts1'));
  await expect(page.getByTestId('status-bar')).toBeVisible();

  // Click an empty slot → assignment
  await page.getByTestId('slot-2026-07-01_13:00').click();

  // Slot should now display student name
  await expect(page.getByTestId('slot-2026-07-01_13:00')).toContainText('김민준');
  await expect(page.getByTestId('stat-assigned')).toHaveText('1');
  await expect(page.getByTestId('stat-unassigned')).toHaveText('0');

  // Status bar should be hidden after assignment
  await expect(page.getByTestId('status-bar')).not.toBeVisible();
});

test('5. 자동 배정: __autoAssign 헬퍼로 슬롯 채우기', async ({ page }) => {
  await page.evaluate(() => {
    window.__generateSchedule(['2026-07-01'], '13:00', '14:00', 15);
    window.__setState({
      students: [
        { id: 'aa1', number: 1, name: '김민준' },
        { id: 'aa2', number: 2, name: '이수현' },
        { id: 'aa3', number: 3, name: '박지호' }
      ]
    });
  });

  const count = await page.evaluate(() => window.__autoAssign());
  expect(count).toBe(3);

  await expect(page.getByTestId('stat-assigned')).toHaveText('3');
  await expect(page.getByTestId('stat-unassigned')).toHaveText('0');

  // All 3 assigned slots should show names
  await expect(page.locator('.slot-cell.slot-assigned')).toHaveCount(3);
});

test('6. localStorage 영속성: context.newPage()로 검증', async ({ browser }) => {
  const context = await browser.newContext();
  const page1 = await context.newPage();

  await page1.addInitScript(() => localStorage.clear());
  await page1.goto('http://127.0.0.1:8080');
  await page1.waitForLoadState('networkidle');

  // Set state and force-save to localStorage
  await page1.evaluate(() => {
    window.__generateSchedule(['2026-07-02'], '09:00', '10:00', 15);
    window.__setState({
      students: [
        { id: 'pp1', number: 1, name: '홍길동' },
        { id: 'pp2', number: 2, name: '이몽룡' }
      ]
    });
    localStorage.setItem('pms_data', JSON.stringify(window.__getState()));
  });

  // Open new page in same context — should load saved data
  const page2 = await context.newPage();
  await page2.goto('http://127.0.0.1:8080');
  await page2.waitForLoadState('networkidle');

  const total = await page2.getByTestId('stat-total').textContent();
  expect(total).toBe('2');

  // Grid should be rendered (slots were generated)
  await expect(page2.getByTestId('time-table-wrapper')).toBeVisible();

  await context.close();
});

test('7. JSON 내보내기: 다운로드 이벤트 확인', async ({ page }) => {
  await page.evaluate(() => {
    window.__setState({
      students: [{ id: 'ex1', number: 1, name: '테스트' }]
    });
  });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('btn-export-json').click()
  ]);

  expect(download.suggestedFilename()).toContain('면담시간표');
  expect(download.suggestedFilename()).toMatch(/\.json$/);
});

test('8. 인쇄 버튼: window.print 호출 확인', async ({ page }) => {
  // Override window.print after page load via evaluate
  await page.evaluate(() => {
    window.__printCalled = false;
    window.print = () => { window.__printCalled = true; };
  });

  await page.getByTestId('btn-print').click();

  const called = await page.evaluate(() => window.__printCalled);
  expect(called).toBe(true);
});

test('9. 미배정 카운트: 배정 후 즉시 갱신', async ({ page }) => {
  await page.evaluate(() => {
    window.__generateSchedule(['2026-07-01'], '13:00', '14:00', 15);
    window.__setState({
      students: [
        { id: 'uu1', number: 1, name: '김민준' },
        { id: 'uu2', number: 2, name: '이수현' }
      ]
    });
  });

  // Initial: 2 unassigned
  await expect(page.getByTestId('stat-unassigned')).toHaveText('2');
  await expect(page.getByTestId('stat-assigned')).toHaveText('0');

  // Assign one
  await page.evaluate(() => window.__assignSlot('2026-07-01_13:00', 'uu1'));

  await expect(page.getByTestId('stat-unassigned')).toHaveText('1');
  await expect(page.getByTestId('stat-assigned')).toHaveText('1');

  // Assign second
  await page.evaluate(() => window.__assignSlot('2026-07-01_13:15', 'uu2'));

  await expect(page.getByTestId('stat-unassigned')).toHaveText('0');
  await expect(page.getByTestId('stat-assigned')).toHaveText('2');
});

test('10. 슬롯 잠금/해제: __toggleLock 헬퍼', async ({ page }) => {
  await page.evaluate(() => {
    window.__generateSchedule(['2026-07-01'], '13:00', '13:30', 15);
  });

  const slot = page.getByTestId('slot-2026-07-01_13:00');

  // Initially empty
  await expect(slot).toHaveClass(/slot-empty/);

  // Lock
  await page.evaluate(() => window.__toggleLock('2026-07-01_13:00'));
  await expect(slot).toHaveClass(/slot-locked/);
  await expect(slot).toContainText('사용 불가');

  // Unlock
  await page.evaluate(() => window.__toggleLock('2026-07-01_13:00'));
  await expect(slot).not.toHaveClass(/slot-locked/);
  await expect(slot).toHaveClass(/slot-empty/);
});
