import { getCurriculumForLevel } from '../../curriculum';
import type { LevelId, VocabularyItem } from '../types/curriculum';
import type {
  TutorChatRequest,
  TutorChatResponse,
  VisionAnalyzeRequest,
  VisionAnalyzeResponse,
  VisionEnhanceRequest,
  VisionEnhanceResponse,
} from './aiService';

interface GrammarMatch {
  correction: string;
  grammarNote: string;
  arabicTip: string;
}

interface ColorBucketStat {
  name: string;
  ar: string;
  count: number;
}

interface CanvasVisualSummary {
  inkRatio: number;
  dominantColor: ColorBucketStat;
  secondColor: ColorBucketStat | null;
  presentColors: string[];
  aspectRatio: number;
  centeredness: number;
  sampledDots: Array<{ x: number; y: number; color: string; r: number }>;
}

const COLOR_DEFINITIONS: Array<{
  name: string;
  ar: string;
  match: (r: number, g: number, b: number) => boolean;
}> = [
  {
    name: 'red',
    ar: 'أحمر',
    match: (r, g, b) => r > 155 && g < 105 && b < 105 && r - g > 45,
  },
  {
    name: 'orange',
    ar: 'برتقالي',
    match: (r, g, b) => r > 180 && g >= 95 && g <= 175 && b < 95 && r - g > 25,
  },
  {
    name: 'yellow',
    ar: 'أصفر',
    match: (r, g, b) => r > 185 && g > 170 && b < 115,
  },
  {
    name: 'green',
    ar: 'أخضر',
    match: (r, g, b) => g > 115 && g - r > 22 && g - b > 18,
  },
  {
    name: 'blue',
    ar: 'أزرق',
    match: (r, g, b) => b > 120 && b - r > 28 && b - g > 10,
  },
  {
    name: 'purple',
    ar: 'بنفسجي',
    match: (r, g, b) => r > 105 && b > 125 && g < 110 && Math.abs(r - b) < 75,
  },
  {
    name: 'pink',
    ar: 'وردي',
    match: (r, g, b) => r > 185 && b > 125 && g < 165 && r - g > 30,
  },
  {
    name: 'brown',
    ar: 'بني',
    match: (r, g, b) => r >= 85 && r <= 170 && g >= 45 && g <= 115 && b < 85 && r > g && g >= b,
  },
  {
    name: 'black',
    ar: 'أسود',
    match: (r, g, b) => r < 75 && g < 75 && b < 75,
  },
];

function formatNamePrefix(name?: string): string {
  const clean = name?.trim();
  return clean ? `${clean}, ` : '';
}

function pickRandom<T>(items: T[], seedOffset = 0): T {
  const idx = Math.abs(Math.floor((Date.now() / 1000 + seedOffset) % items.length));
  return items[idx] ?? items[0];
}

function getLevelVocabulary(levelId: LevelId): VocabularyItem[] {
  const curriculum = getCurriculumForLevel(levelId);
  const all: VocabularyItem[] = [];
  for (const seq of curriculum.sequences) {
    for (const sec of seq.sections) {
      for (const vocab of sec.vocabulary) {
        all.push(vocab);
      }
    }
  }
  return all;
}

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function checkCommonGrammar(rawText: string): GrammarMatch | null {
  const trimmed = rawText.trim();
  if (!trimmed || /[\u0600-\u06FF]/.test(trimmed)) return null;

  if (/\bi\b/.test(trimmed) && !/\bI\b/.test(trimmed)) {
    const fixed = trimmed.replace(/\bi\b/g, 'I');
    return {
      correction: `You can write: "${fixed}"`,
      grammarNote: 'Always capitalize the pronoun "I" in English.',
      arabicTip: 'ضمير المتكلم "I" (أنا) يُكتب دائماً بحرف كبير في الإنجليزية.',
    };
  }

  if (/\bi\s+(is|are)\b/i.test(trimmed)) {
    const fixed = trimmed.replace(/\bi\s+(is|are)\b/gi, 'I am');
    return {
      correction: `Nice try! Say: "${fixed}"`,
      grammarNote: 'Use "am" with "I" (I am).',
      arabicTip: 'نستخدم "am" مع الضمير "I": فنقول I am.',
    };
  }

  if (/\b(he|she|it)\s+are\b/i.test(trimmed)) {
    const fixed = trimmed.replace(/\b(he|she|it)\s+are\b/gi, '$1 is');
    return {
      correction: `Nice try! Say: "${fixed}"`,
      grammarNote: 'Use "is" with he, she, and it.',
      arabicTip: 'مع الضمائر he / she / it نستخدم "is" وليس "are".',
    };
  }

  if (/\b(we|they|you)\s+is\b/i.test(trimmed)) {
    const fixed = trimmed.replace(/\b(we|they|you)\s+is\b/gi, '$1 are');
    return {
      correction: `Nice try! Say: "${fixed}"`,
      grammarNote: 'Use "are" with you, we, and they.',
      arabicTip: 'مع الضمائر you / we / they نستخدم "are".',
    };
  }

  if (/\bi\s+am\s+(go|like|want|play|eat|read|have|live|love)\b/i.test(trimmed)) {
    const fixed = trimmed.replace(
      /\bi\s+am\s+(go|like|want|play|eat|read|have|live|love)\b/gi,
      'I $1'
    );
    return {
      correction: `Great effort! You can say: "${fixed}"`,
      grammarNote: 'Use the base verb directly for habits and facts (no "am" before like/go/play).',
      arabicTip: 'في المضارع البسيط نقول "I like" أو "I go" مباشرة دون وضع "am" قبل الفعل.',
    };
  }

  if (/\bi\s+has\b/i.test(trimmed)) {
    const fixed = trimmed.replace(/\bi\s+has\b/gi, 'I have');
    return {
      correction: `Almost! Say: "${fixed}"`,
      grammarNote: 'Use "have" with I, you, we, they; use "has" with he, she, it.',
      arabicTip: 'نقول "I have" مع أنا، و"he/she has" مع هو/هي.',
    };
  }

  if (/\b(he|she)\s+(like|play|go|want|eat|live|have)\b/i.test(trimmed)) {
    const fixed = trimmed.replace(
      /\b(he|she)\s+(like|play|go|want|eat|live|have)\b/gi,
      (_m, subj: string, verb: string) => {
        const lowerVerb = verb.toLowerCase();
        if (lowerVerb === 'have') return `${subj} has`;
        if (lowerVerb === 'go') return `${subj} goes`;
        return `${subj} ${lowerVerb}s`;
      }
    );
    return {
      correction: `Good try! Say: "${fixed}"`,
      grammarNote: 'Add -s or -es to verbs after he, she, or it in the present simple.',
      arabicTip: 'نضيف حرف s للفعل بعد he أو she أو it في المضارع البسيط.',
    };
  }

  if (/\ba\s+[aeiou][a-z]+\b/i.test(trimmed)) {
    const fixed = trimmed.replace(/\ba\s+([aeiou][a-z]+)\b/gi, 'an $1');
    return {
      correction: `Tip: "${fixed}"`,
      grammarNote: 'Use "an" before words starting with a vowel sound (a, e, i, o, u).',
      arabicTip: 'نستخدم أداة التنكير "an" قبل الكلمات التي تبدأ بصوت حرف علّة (a, e, i, o, u).',
    };
  }

  if (/\bi\s+no\s+([a-z]+)\b/i.test(trimmed)) {
    const fixed = trimmed.replace(/\bi\s+no\s+([a-z]+)\b/gi, 'I do not $1');
    return {
      correction: `You can say: "${fixed}"`,
      grammarNote: 'Use "do not" (don\'t) to make negative sentences in English.',
      arabicTip: 'للنفي في الإنجليزية نستخدم "do not" قبل الفعل بدلاً من "no".',
    };
  }

  return null;
}

function findMatchingVocab(
  text: string,
  vocabList: VocabularyItem[],
  allowedWords: string[]
): VocabularyItem | undefined {
  const lower = text.toLowerCase();
  const tokens = normalizeWords(lower);

  const byExact = vocabList.find(
    (v) =>
      lower.includes(v.word.toLowerCase()) ||
      tokens.includes(v.word.toLowerCase().split(' ')[0]) ||
      (v.arabicHint && text.includes(v.arabicHint))
  );
  if (byExact) return byExact;

  if (allowedWords.length > 0) {
    const allowedMatch = allowedWords.find((w) => lower.includes(w.toLowerCase()));
    if (allowedMatch) {
      return vocabList.find((v) => v.word.toLowerCase() === allowedMatch.toLowerCase());
    }
  }
  return undefined;
}

function buildSyllableGuide(word: string): string {
  const clean = word.trim();
  if (!clean) return '';
  const vowels = clean.match(/[aeiouy]+/gi);
  if (!vowels || vowels.length <= 1) {
    return `${clean} (1 clear beat — say it smoothly!)`;
  }
  const chunks = clean
    .replace(/([aeiouy]+)([^aeiouy]+)/gi, '$1-$2')
    .replace(/-+$/, '')
    .split('-')
    .filter(Boolean);
  if (chunks.length >= 2) {
    chunks[0] = chunks[0].toUpperCase();
    return `${chunks.join('-')} (stress on the first beat)`;
  }
  return clean;
}

function buildQuizQuestion(
  vocabList: VocabularyItem[],
  allowedWords: string[],
  seed: number
): { prompt: string; arabicTip: string; choices: string[]; answer: string } {
  const preferredPool = vocabList.filter((v) =>
    allowedWords.some((w) => w.toLowerCase() === v.word.toLowerCase())
  );
  const pool = preferredPool.length >= 3 ? preferredPool : vocabList;
  const target = pickRandom(pool, seed);
  const distractors = pool
    .filter((v) => v.word.toLowerCase() !== target.word.toLowerCase())
    .slice(0, 2)
    .map((v) => v.word);

  const options = [target.word, ...distractors];
  const rotated =
    options.length === 3
      ? [options[seed % 3], options[(seed + 1) % 3], options[(seed + 2) % 3]]
      : options;

  return {
    prompt: `Quick Quiz! Which English word means "${target.arabicHint}"?`,
    arabicTip: `اختر الكلمة الإنجليزية التي تعني "${target.arabicHint}".`,
    choices: rotated,
    answer: target.word,
  };
}

export async function generateLocalTutorReply(
  payload: TutorChatRequest
): Promise<TutorChatResponse> {
  await new Promise((r) => window.setTimeout(r, 220));

  const isPrimary =
    payload.levelId === '3ap' || payload.levelId === '4ap' || payload.levelId === '5ap';
  const suppressArabic = payload.arabicSupportLevel === 'minimal';
  const vocabList = getLevelVocabulary(payload.levelId);
  const allowedWords = payload.allowedWords ?? [];
  const rawMessage = payload.message.trim();
  const lower = rawMessage.toLowerCase();
  const namePrefix = formatNamePrefix(payload.learnerName);
  const grammarMatch = checkCommonGrammar(rawMessage);
  const matchedVocab = findMatchingVocab(rawMessage, vocabList, allowedWords);
  const focusVocab =
    matchedVocab ??
    vocabList.find((v) =>
      allowedWords.some((w) => w.toLowerCase() === v.word.toLowerCase())
    ) ??
    vocabList[0];

  const teachingMode = payload.teachingMode ?? 'conversation';
  const lastModelMsg = [...(payload.history ?? [])]
    .reverse()
    .find((h) => h.role === 'model')?.text;

  // 1. Handle Quiz mode cleanly (check previous quiz answer + ask next question)
  if (teachingMode === 'quiz') {
    const quotedMatch = lastModelMsg?.match(/means\s+"([^"]+)"/i);
    if (quotedMatch) {
      const askedMeaningAr = quotedMatch[1];
      const expectedVocab = vocabList.find((v) => v.arabicHint === askedMeaningAr);
      if (expectedVocab) {
        const isRight = lower.includes(expectedVocab.word.toLowerCase());
        const nextQuiz = buildQuizQuestion(vocabList, allowedWords, rawMessage.length + 3);
        return {
          reply: isRight
            ? `Spot on, ${namePrefix}"${expectedVocab.word}" is correct! ${nextQuiz.prompt}`
            : `Good try! "${askedMeaningAr}" is "${expectedVocab.word}". ${nextQuiz.prompt}`,
          recastCorrection: isRight
            ? ''
            : `Remember: ${expectedVocab.word} — "${expectedVocab.exampleSentence}"`,
          grammarNote: isRight
            ? `Example: ${expectedVocab.exampleSentence}`
            : `Practice sentence: ${expectedVocab.exampleSentence}`,
          arabicTip: suppressArabic ? '' : nextQuiz.arabicTip,
          suggestedReplies: nextQuiz.choices,
          model: 'free-builtin-tutor',
        };
      }
    }

    const quiz = buildQuizQuestion(vocabList, allowedWords, rawMessage.length + 1);
    return {
      reply: `${namePrefix}let's practice! ${quiz.prompt}`,
      recastCorrection: grammarMatch?.correction ?? '',
      grammarNote: `Focus word check from your level (${payload.levelId.toUpperCase()}).`,
      arabicTip: suppressArabic ? '' : quiz.arabicTip,
      suggestedReplies: quiz.choices,
      model: 'free-builtin-tutor',
    };
  }

  // 2. Handle Explain mode (Lesson grammar, phonics & Arabic breakdown)
  if (teachingMode === 'explain' || /اشرح|قاعدة|explain|grammar|rule/i.test(lower)) {
    const lessonTitle = payload.lessonContext?.title || payload.scenarioContext || 'Today’s Lesson';
    const grammarFocus = payload.lessonContext?.grammarFocus?.[0];
    const phonicsFocus = payload.lessonContext?.phonicsFocus?.[0];

    const exampleWord = focusVocab?.word ?? allowedWords[0] ?? 'hello';
    const exampleSentence =
      focusVocab?.exampleSentence ?? `Let us practice using "${exampleWord}" today.`;

    return {
      reply: isPrimary
        ? `${namePrefix}let's learn ${lessonTitle}! Repeat: ${exampleSentence}`
        : `Great question, ${namePrefix}let's break down ${lessonTitle}. ${
            grammarFocus ? `Key rule: ${grammarFocus}. ` : ''
          }For example: "${exampleSentence}" Try making your own short sentence!`,
      recastCorrection: grammarMatch?.correction ?? '',
      grammarNote:
        grammarFocus ??
        phonicsFocus ??
        `Key words: ${allowedWords.slice(0, 4).join(', ') || exampleWord}`,
      arabicTip: suppressArabic
        ? ''
        : matchedVocab
          ? `كلمة "${matchedVocab.word}" تعني "${matchedVocab.arabicHint}". مثال: ${matchedVocab.exampleSentence}`
          : `في هذا الدرس نركّز على "${exampleWord}" (${focusVocab?.arabicHint ?? 'مفردة أساسية'}). اكتب جملة قصيرة للتدريب!`,
      suggestedReplies: [
        `I can say ${exampleWord}!`,
        focusVocab?.exampleSentence ?? `Tell me more about ${exampleWord}`,
        'Quiz me on this lesson!',
      ].map((s) => s.slice(0, 48)),
      model: 'free-builtin-tutor',
    };
  }

  // 3. Handle Pronunciation mode
  if (teachingMode === 'pronunciation' || /نطق|صوت|pronounce|phonics|stress|say/i.test(lower)) {
    const targetWord = matchedVocab?.word || focusVocab?.word || allowedWords[0] || 'English';
    const guide = buildSyllableGuide(targetWord);
    const accentHint =
      payload.speechAccent === 'en-US'
        ? 'American accent (en-US): pronounce R clearly.'
        : 'British accent (en-GB): keep vowels crisp and clear.';

    return {
      reply: isPrimary
        ? `Listen and say "${targetWord}"! Now say it in a sentence.`
        : `Great pronunciation practice, ${namePrefix}try saying "${targetWord}" slowly: ${guide}. Can you repeat it aloud?`,
      recastCorrection: grammarMatch?.correction ?? '',
      grammarNote: `${guide} · ${accentHint}`,
      arabicTip: suppressArabic
        ? ''
        : `انطق كلمة "${targetWord}" (${focusVocab?.arabicHint ?? ''}) ببطء ثم أعد الضغط على زر الاستماع لمقارنة نطقك.`,
      suggestedReplies: [
        targetWord,
        focusVocab?.exampleSentence ?? `I can say ${targetWord}.`,
        'Give me another word!',
      ],
      model: 'free-builtin-tutor',
    };
  }

  // 4. Arabic translation / meaning requests inside conversation
  if (/[\u0600-\u06FF]/.test(rawMessage)) {
    if (matchedVocab) {
      return {
        reply: isPrimary
          ? `"${matchedVocab.word}" means ${matchedVocab.arabicHint}! Say: ${matchedVocab.word}.`
          : `In English, "${matchedVocab.arabicHint}" is "${matchedVocab.word}". Example: "${matchedVocab.exampleSentence}" Try using it!`,
        recastCorrection: '',
        grammarNote: `Vocabulary: ${matchedVocab.word} (${matchedVocab.frenchHint || 'EN'})`,
        arabicTip: suppressArabic
          ? ''
          : `الكلمة هي "${matchedVocab.word}" وتعني "${matchedVocab.arabicHint}". حاول كتابة جملة قصيرة بها الآن!`,
        suggestedReplies: [
          matchedVocab.exampleSentence,
          `I like ${matchedVocab.word}.`,
          'Quiz me!',
        ],
        model: 'free-builtin-tutor',
      };
    }

    const sampleWord = focusVocab?.word ?? 'hello';
    const sampleMeaning = focusVocab?.arabicHint ?? 'مرحباً';
    return {
      reply: isPrimary
        ? `Great! Let's speak English. Try saying: "Hello, my name is ${payload.learnerName || 'friend'}!"`
        : `Great question! Let's practice in English together. Today's word is "${sampleWord}". Can you write a short English sentence with it?`,
      recastCorrection: '',
      grammarNote: `Target word: "${sampleWord}" (${sampleMeaning})`,
      arabicTip: suppressArabic
        ? ''
        : `تدرّب على كتابة جمل إنجليزية بسيطة، مثلاً باستخدام "${sampleWord}" (${sampleMeaning}).`,
      suggestedReplies: [
        `Hello! I am ${payload.learnerName || 'happy'}.`,
        focusVocab?.exampleSentence ?? `I like ${sampleWord}.`,
        'Explain this lesson',
      ],
      model: 'free-builtin-tutor',
    };
  }

  // 5. Contextual English Conversation Mode
  if (/^(hi|hello|hey|good morning|good afternoon|good evening|salam)\b/i.test(lower)) {
    const followUp = focusVocab
      ? `How are you today? Can you use "${focusVocab.word}"?`
      : 'How are you today?';
    return {
      reply: isPrimary
        ? `Hello ${namePrefix}I am great! ${followUp}`
        : `Hello ${namePrefix}so happy to chat with you! ${followUp}`,
      recastCorrection: grammarMatch?.correction ?? '',
      grammarNote: grammarMatch?.grammarNote ?? 'Polite greetings start any friendly conversation.',
      arabicTip: suppressArabic
        ? ''
        : grammarMatch?.arabicTip ?? 'بداية رائعة! أجب بجملة بسيطة مثل "I am fine, thank you."',
      suggestedReplies: [
        'I am fine, thank you!',
        focusVocab ? `I know ${focusVocab.word}!` : 'I love learning English!',
        'How are you?',
      ],
      model: 'free-builtin-tutor',
    };
  }

  if (/\b(my name is|i am|i'm)\b/i.test(lower) && /\b(fine|good|happy|great|years|old)\b/i.test(lower)) {
    const promptWord = focusVocab?.word ?? allowedWords[0] ?? 'school';
    return {
      reply: isPrimary
        ? `Awesome, ${namePrefix}! What do you like: ${promptWord}?`
        : `Wonderful to hear that, ${namePrefix}! Tell me one thing you like or learned today.`,
      recastCorrection: grammarMatch?.correction ?? '',
      grammarNote: grammarMatch?.grammarNote ?? 'Great full-sentence answer!',
      arabicTip: suppressArabic
        ? ''
        : grammarMatch?.arabicTip ?? `أحسنت! واصل التحدّث بجمل كاملة مثل "I like ${promptWord}."`,
      suggestedReplies: [
        `I like ${promptWord}.`,
        focusVocab?.exampleSentence ?? 'I like learning English!',
        'Ask me a question!',
      ],
      model: 'free-builtin-tutor',
    };
  }

  if (matchedVocab) {
    const nextWord =
      vocabList.find((v) => v.word.toLowerCase() !== matchedVocab.word.toLowerCase()) ??
      matchedVocab;
    return {
      reply: isPrimary
        ? `Super! "${matchedVocab.word}" is great! Try "${nextWord.word}" next.`
        : `Well done using "${matchedVocab.word}", ${namePrefix}! Example: "${matchedVocab.exampleSentence}" What about "${nextWord.word}"?`,
      recastCorrection: grammarMatch?.correction ?? '',
      grammarNote:
        grammarMatch?.grammarNote ??
        `Nice vocabulary choice: "${matchedVocab.word}" (${matchedVocab.arabicHint}).`,
      arabicTip: suppressArabic
        ? ''
        : grammarMatch?.arabicTip ?? `ممتاز! استخدمت كلمة "${matchedVocab.word}" (${matchedVocab.arabicHint}) بشكل رائع.`,
      suggestedReplies: [
        nextWord.exampleSentence,
        `I like ${nextWord.word}.`,
        'Quiz me now!',
      ],
      model: 'free-builtin-tutor',
    };
  }

  // General encouraging fallback response tailored to cycle & grammar
  const suggestedWord = focusVocab?.word ?? allowedWords[0] ?? 'English';
  return {
    reply: isPrimary
      ? `Great job, ${namePrefix}! Now try saying: "I like ${suggestedWord}."`
      : `Good effort, ${namePrefix}! You wrote cleanly. Can you add one more sentence about "${suggestedWord}"?`,
    recastCorrection: grammarMatch?.correction ?? '',
    grammarNote:
      grammarMatch?.grammarNote ??
      `Try practicing with level word "${suggestedWord}".`,
    arabicTip: suppressArabic
      ? ''
      : grammarMatch?.arabicTip ??
        `محاولة موفّقة! يمكنك استخدام الكلمة "${suggestedWord}" (${focusVocab?.arabicHint ?? ''}) في جملتك القادمة.`,
    suggestedReplies: [
      `I like ${suggestedWord}.`,
      focusVocab?.exampleSentence ?? 'Can you explain this word?',
      'Quiz me!',
    ],
    model: 'free-builtin-tutor',
  };
}

async function analyzeImagePixels(imageBase64: string): Promise<CanvasVisualSummary> {
  const defaultSummary: CanvasVisualSummary = {
    inkRatio: 0.15,
    dominantColor: { name: 'blue', ar: 'أزرق', count: 1 },
    secondColor: null,
    presentColors: ['blue'],
    aspectRatio: 1.2,
    centeredness: 0.7,
    sampledDots: [],
  };

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return defaultSummary;
  }

  const normalizedUrl = imageBase64.startsWith('data:')
    ? imageBase64
    : `data:image/png;base64,${imageBase64}`;

  return new Promise<CanvasVisualSummary>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = 96;
        const h = 64;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(defaultSummary);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;

        const counts = new Map<string, number>();
        let nonWhiteCount = 0;
        let minX = w;
        let maxX = 0;
        let minY = h;
        let maxY = 0;
        const sampledDots: Array<{ x: number; y: number; color: string; r: number }> = [];

        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = (y * w + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];

            const isNearWhite = r > 236 && g > 236 && b > 236;
            if (isNearWhite) continue;

            nonWhiteCount += 1;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;

            if (sampledDots.length < 480 && (x + y) % 2 === 0) {
              sampledDots.push({
                x: Math.round((x / w) * 500 + 30),
                y: Math.round((y / h) * 300 + 30),
                color: `rgb(${r},${g},${b})`,
                r: 5,
              });
            }

            for (const def of COLOR_DEFINITIONS) {
              if (def.match(r, g, b)) {
                counts.set(def.name, (counts.get(def.name) ?? 0) + 1);
                break;
              }
            }
          }
        }

        const sorted: ColorBucketStat[] = Array.from(counts.entries())
          .map(([name, count]) => ({
            name,
            ar: COLOR_DEFINITIONS.find((d) => d.name === name)?.ar ?? name,
            count,
          }))
          .sort((a, b) => b.count - a.count);

        const spanW = Math.max(1, maxX - minX + 1);
        const spanH = Math.max(1, maxY - minY + 1);
        const inkRatio = nonWhiteCount / (w * h);

        resolve({
          inkRatio,
          dominantColor: sorted[0] ?? { name: 'colorful', ar: 'ملوّن', count: nonWhiteCount },
          secondColor: sorted[1] ?? null,
          presentColors: sorted.map((s) => s.name),
          aspectRatio: spanW / spanH,
          centeredness: 1 - Math.abs((minX + maxX) / 2 - w / 2) / (w / 2),
          sampledDots,
        });
      } catch {
        resolve(defaultSummary);
      }
    };
    img.onerror = () => resolve(defaultSummary);
    img.src = normalizedUrl;
  });
}

function capitalizeSentenceWord(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

export async function analyzeLocalDrawing(
  params: VisionAnalyzeRequest
): Promise<VisionAnalyzeResponse> {
  await new Promise((r) => window.setTimeout(r, 260));
  const summary = await analyzeImagePixels(params.imageBase64);
  const suppressArabic = params.arabicSupportLevel === 'minimal';
  const namePrefix = formatNamePrefix(params.learnerName);
  const isPrimary =
    params.levelId === '3ap' || params.levelId === '4ap' || params.levelId === '5ap';

  if (params.mode === 'guided_color') {
    const promptLower = (params.targetPrompt ?? '').toLowerCase();
    const expectedColor = COLOR_DEFINITIONS.find((c) => promptLower.includes(c.name));
    const matched = expectedColor
      ? summary.presentColors.includes(expectedColor.name)
      : summary.inkRatio > 0.02;

    const colorWord = expectedColor?.name ?? summary.dominantColor.name;
    const colorAr = expectedColor?.ar ?? summary.dominantColor.ar;
    const objectWord = promptLower.includes('apple')
      ? 'apple'
      : promptLower.includes('sun')
        ? 'sun'
        : promptLower.includes('tree')
          ? 'tree'
          : promptLower.includes('car')
            ? 'car'
            : promptLower.includes('flower')
              ? 'flower'
              : 'picture';

    return {
      identifiedWord: `${capitalizeSentenceWord(colorWord)} ${objectWord}`,
      simpleSentence: matched
        ? `The ${objectWord} is ${colorWord}!`
        : `Let us color the ${objectWord} ${colorWord}.`,
      encouragement: matched
        ? `Great job, ${namePrefix}lovely ${colorWord} coloring!`
        : `Nice try, ${namePrefix}try adding ${colorWord} paint!`,
      grammarTip: `Adjectives like "${colorWord}" go before nouns: "a ${colorWord} ${objectWord}".`,
      arabicHint: suppressArabic
        ? ''
        : matched
          ? `أحسنت! اللون ${colorAr} رائع وجميل.`
          : `أضف اللون ${colorAr} داخل الرسمة لإتمام التحدي.`,
      score: matched ? 5 : 3,
    };
  }

  if (params.mode === 'describe_picture') {
    const desc = (params.userDescription ?? '').trim();
    const grammarMatch = checkCommonGrammar(desc);
    const wordCount = desc.split(/\s+/).filter(Boolean).length;
    const hasEndPunctuation = /[.!?]$/.test(desc);
    const startsCapital = /^[A-Z]/.test(desc);

    let improved = desc;
    if (grammarMatch?.correction) {
      improved = desc;
    } else if (!startsCapital || !hasEndPunctuation) {
      const cap = desc ? desc[0].toUpperCase() + desc.slice(1) : 'There is a colorful scene.';
      improved = /[.!?]$/.test(cap) ? cap : `${cap}.`;
    }

    const score = Math.min(
      5,
      Math.max(2, (wordCount >= 5 ? 3 : 2) + (startsCapital ? 1 : 0) + (hasEndPunctuation ? 1 : 0))
    );

    return {
      identifiedWord: `${capitalizeSentenceWord(summary.dominantColor.name)} scene`,
      simpleSentence:
        improved || `I can see a bright ${summary.dominantColor.name} picture in this scene.`,
      encouragement:
        wordCount >= 6
          ? `Well written, ${namePrefix}great detail in your description!`
          : `Good start, ${namePrefix}try adding two more describing words!`,
      grammarTip:
        grammarMatch?.grammarNote ??
        (!startsCapital
          ? 'Start every English sentence with a capital letter.'
          : !hasEndPunctuation
            ? 'End every descriptive sentence with a period (.).'
            : 'Use "There is / There are" and color adjectives to make descriptions vivid.'),
      arabicHint: suppressArabic
        ? ''
        : grammarMatch?.arabicTip ??
          'تذكّر أن تبدأ الجملة الإنجليزية بحرف كبير وتنهيها بنقطة (.)، مع وصف الألوان والأشياء.',
      score,
    };
  }

  // Free Draw mode heuristic identification from real canvas pixels + geometry
  const cName = summary.dominantColor.name;
  const cAr = summary.dominantColor.ar;
  let guessWord = `${capitalizeSentenceWord(cName)} drawing`;
  let guessSentence = `Look at this ${cName} drawing!`;

  if (cName === 'yellow' || cName === 'orange') {
    guessWord = 'Bright Sun';
    guessSentence = isPrimary ? 'Look! It is a yellow sun.' : 'That looks like a bright sunny sky!';
  } else if (cName === 'green') {
    guessWord = summary.aspectRatio < 0.9 ? 'Green Tree' : 'Green Nature';
    guessSentence = isPrimary ? 'I see a green tree!' : 'What a lovely green tree and nature sketch!';
  } else if (cName === 'red' || cName === 'pink') {
    guessWord = 'Red Flower';
    guessSentence = isPrimary ? 'It is a pretty red flower!' : 'You drew a cheerful red flower!';
  } else if (cName === 'blue') {
    guessWord = summary.aspectRatio > 1.25 ? 'Blue Sea' : 'Blue Sky';
    guessSentence = isPrimary ? 'I see blue water and sky!' : 'Nice blue colors in your artwork!';
  } else if (summary.secondColor) {
    guessWord = 'Colorful Rainbow';
    guessSentence = `I see ${cName} and ${summary.secondColor.name}!`;
  }

  return {
    identifiedWord: guessWord,
    simpleSentence: guessSentence,
    encouragement: `Awesome art, ${namePrefix}keep drawing!`,
    grammarTip: `Practice saying: "It is ${cName === 'orange' ? 'an' : 'a'} ${cName} picture."`,
    arabicHint: suppressArabic
      ? ''
      : `رسمة جميلة يغلب عليها اللون ${cAr}! استمع للجملة الإنجليزية ورددها.`,
    score: summary.inkRatio > 0.08 ? 5 : 4,
  };
}

export async function enhanceLocalDrawing(
  params: VisionEnhanceRequest
): Promise<VisionEnhanceResponse> {
  await new Promise((r) => window.setTimeout(r, 280));
  const summary = await analyzeImagePixels(params.imageBase64);
  const namePrefix = formatNamePrefix(params.learnerName);
  const style = params.creativeStyle ?? 'storybook';

  const bgPalette =
    style === 'space'
      ? { top: '#1e1b4b', bottom: '#4338ca', ground: '#312e81', accent: '#fde047' }
      : style === 'nature'
        ? { top: '#bae6fd', bottom: '#e0f2fe', ground: '#86efac', accent: '#fbbf24' }
        : style === 'cartoon'
          ? { top: '#fef3c7', bottom: '#fde68a', ground: '#bbf7d0', accent: '#fb7185' }
          : { top: '#e0e7ff', bottom: '#fce7f3', ground: '#dcfce7', accent: '#f59e0b' };

  const dotsMarkup = summary.sampledDots
    .map(
      (d) =>
        `<circle cx="${d.x}" cy="${d.y}" r="${d.r}" fill="${d.color}" opacity="0.92" />`
    )
    .join('');

  const svgArtwork = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="360" viewBox="0 0 560 360">
  <defs>
    <linearGradient id="lkSky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${bgPalette.top}" />
      <stop offset="100%" stop-color="${bgPalette.bottom}" />
    </linearGradient>
    <radialGradient id="lkSun" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${bgPalette.accent}" stop-opacity="0.95" />
      <stop offset="100%" stop-color="${bgPalette.accent}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect x="0" y="0" width="560" height="360" fill="url(#lkSky)" />
  <circle cx="485" cy="68" r="56" fill="url(#lkSun)" />
  <circle cx="485" cy="68" r="24" fill="${bgPalette.accent}" />
  <path d="M0 285 Q140 250 280 285 T560 278 L560 360 L0 360 Z" fill="${bgPalette.ground}" opacity="0.9" />
  <g fill="#ffffff" opacity="0.72">
    <ellipse cx="105" cy="64" rx="34" ry="15" />
    <ellipse cx="130" cy="58" rx="26" ry="13" />
    <ellipse cx="320" cy="48" rx="28" ry="12" />
  </g>
  <rect x="26" y="22" width="508" height="316" rx="22" fill="#ffffff" fill-opacity="0.78" stroke="${bgPalette.accent}" stroke-width="3" stroke-dasharray="10 6" />
  <g stroke-linecap="round" stroke-linejoin="round">${dotsMarkup}</g>
  <g fill="${bgPalette.accent}">
    <polygon points="56,48 59,56 67,56 61,61 63,69 56,64 49,69 51,61 45,56 53,56" />
    <polygon points="502,300 505,307 512,307 506,312 508,319 502,315 496,319 498,312 492,307 499,307" />
  </g>
</svg>`;

  return {
    title: `Storybook ${capitalizeSentenceWord(summary.dominantColor.name)} Art`,
    englishSentence: `Look how colorful and creative your ${summary.dominantColor.name} artwork looks now, ${namePrefix}!`,
    arabicNote: `تم تجميل رسمتك محلياً بإطار قصصي وألوان متناسقة (${summary.dominantColor.ar}) مجاناً على جهازك.`,
    svgArtwork,
  };
}
