const video = document.getElementById('webcam');
const canvas = document.getElementById('outputCanvas');
const ctx = canvas.getContext('2d');
const startButton = document.getElementById('startButton');
const calibrateButton = document.getElementById('calibrateButton');
const loadingMsg = document.getElementById('loadingMsg');

let model;
let isSpeaking = false;
let savedFloorColor = null; // 저장된 바닥 색상 객체 {r, g, b}

// 1. 앱 초기화 (카메라 켜기 및 AI 모델 로드)
async function init() {
    startButton.style.display = 'none';
    loadingMsg.style.display = 'block';

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' }
        });
        video.srcObject = stream;
        await new Promise((resolve) => video.onloadedmetadata = resolve);
        
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        // 모델 로드
        model = await cocoSsd.load();
        
        // 기존에 저장된 바닥 색상이 있는지 확인
        const storedColor = localStorage.getItem('floorColor');
        if (storedColor) {
            savedFloorColor = JSON.parse(storedColor);
            announce("저장된 바닥 설정을 불러왔습니다.");
        }

        loadingMsg.style.display = 'none';
        calibrateButton.style.display = 'block';
        
        processFrame(); // 메인 루프 시작
    } catch (err) {
        alert("카메라 접근 권한이 필요합니다.");
        console.error(err);
    }
}

// 2. 바닥 색상 추출 및 저장 (Calibration)
function calibrateFloorColor() {
    // 카메라 화면의 하단 중앙 50x50 픽셀 영역을 샘플링
    const sampleSize = 50;
    const startX = Math.floor(canvas.width / 2 - sampleSize / 2);
    const startY = Math.floor(canvas.height - sampleSize - 50); // 맨 아래에서 살짝 위

    const frameData = ctx.getImageData(startX, startY, sampleSize, sampleSize).data;
    let rSum = 0, gSum = 0, bSum = 0;
    const pixelCount = sampleSize * sampleSize;

    for (let i = 0; i < frameData.length; i += 4) {
        rSum += frameData[i];
        gSum += frameData[i+1];
        bSum += frameData[i+2];
    }

    savedFloorColor = {
        r: Math.round(rSum / pixelCount),
        g: Math.round(gSum / pixelCount),
        b: Math.round(bSum / pixelCount)
    };

    // localStorage에 저장
    localStorage.setItem('floorColor', JSON.stringify(savedFloorColor));
    announce("현재 바닥 색상이 기준점으로 저장되었습니다.");
}

// 3. 바닥 시각적 강조 알고리즘
function highlightSafePath() {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = frame.data;

    // 저장된 색상이 없을 경우 아무 필터도 적용하지 않음
    if (!savedFloorColor) return;

    // 허용 오차 범위 (숫자가 클수록 더 넓은 범위의 비슷한 색을 바닥으로 인식)
    const tolerance = 40; 

    for (let i = 0; i < data.length; i += 4) {
        let r = data[i];
        let g = data[i+1];
        let b = data[i+2];

        // 저장된 색상과 현재 픽셀 색상의 차이 계산
        let rDiff = Math.abs(r - savedFloorColor.r);
        let gDiff = Math.abs(g - savedFloorColor.g);
        let bDiff = Math.abs(b - savedFloorColor.b);

        // 세 색상의 차이가 모두 오차 범위 내에 있으면 바닥으로 인식하고 형광색 입히기
        if (rDiff < tolerance && gDiff < tolerance && bDiff < tolerance) {
            data[i] = 0;       // Red 최소화
            data[i+1] = 255;   // Green 최대화 (형광 연두색)
            data[i+2] = 0;     // Blue 최소화
            data[i+3] = 130;   // 반투명하게 (바닥의 원래 질감은 보이도록)
        }
    }
    ctx.putImageData(frame, 0, 0);

    // 샘플링 영역을 시각적으로 표시 (사용자가 어디를 바닥 기준으로 잡을지 알 수 있도록)
    ctx.strokeStyle = "yellow";
    ctx.lineWidth = 2;
    const sampleSize = 50;
    ctx.strokeRect(canvas.width / 2 - sampleSize / 2, canvas.height - sampleSize - 50, sampleSize, sampleSize);
}

// 4. 객체 인식 및 장애물 경고
async function detectObstacles() {
    const predictions = await model.detect(video);
    
    predictions.forEach(p => {
        const [x, y, width, height] = p.bbox;
        const areaRatio = (width * height) / (canvas.width * canvas.height);

        // 감지된 사물에 박스 그리기
        ctx.strokeStyle = "#FF3B30";
        ctx.lineWidth = 3;
        ctx.strokeRect(x, y, width, height);
        ctx.fillStyle = "white";
        ctx.font = "16px sans-serif";
        ctx.fillText(p.class, x, y > 20 ? y - 10 : 20);

        // 화면 면적의 30% 이상을 차지하는 거대한 물체이고, 현재 음성 안내 중이 아닐 때
        if (areaRatio > 0.30 && !isSpeaking) {
            let krClassName = translateClass(p.class);
            announce(`위험. 전방에 ${krClassName}가 있습니다.`);
        }
    });
}

// 5. 음성 안내 (TTS)
function announce(message) {
    isSpeaking = true;
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = 'ko-KR';
    utterance.rate = 1.1; // 살짝 빠른 속도
    utterance.onend = () => { isSpeaking = false; };
    window.speechSynthesis.speak(utterance);
}

// 6. 영어 단어를 한국어로 간단히 매핑하는 헬퍼 함수
function translateClass(englishClass) {
    const dictionary = {
        'person': '사람', 'car': '자동차', 'bus': '버스', 'truck': '트럭',
        'bicycle': '자전거', 'motorcycle': '오토바이', 'stop sign': '정지 표지판',
        'bench': '벤치', 'dog': '개', 'cat': '고양이', 'chair': '의자'
    };
    return dictionary[englishClass] || englishClass;
}

// 7. 무한 반복 메인 루프
async function processFrame() {
    highlightSafePath();
    await detectObstacles();
    requestAnimationFrame(processFrame);
}

// 이벤트 리스너 연결
startButton.addEventListener('click', init);
calibrateButton.addEventListener('click', calibrateFloorColor);