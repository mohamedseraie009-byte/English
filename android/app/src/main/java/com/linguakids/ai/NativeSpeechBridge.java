package com.linguakids.ai;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import java.util.ArrayList;
import java.util.Locale;
import java.util.UUID;
import org.json.JSONObject;

public class NativeSpeechBridge {

    private final AppCompatActivity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AudioManager audioManager;
    private final AudioAttributes speechAudioAttributes;
    private AudioFocusRequest currentFocusRequest;

    private TextToSpeech tts;
    private boolean ttsReady = false;
    private boolean triedGoogleFallbackEngine = false;
    private String pendingSpeakText = null;
    private String pendingSpeakAccent = "en-GB";
    private double pendingSpeakRate = 0.92;

    private SpeechRecognizer speechRecognizer;
    private String activeSttAccent = "en-GB";
    private String pendingPermissionSttAccent = null;

    private final ActivityResultLauncher<String> micPermissionLauncher;
    private final ActivityResultLauncher<Intent> sttIntentLauncher;

    public NativeSpeechBridge(AppCompatActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        this.audioManager = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
        this.speechAudioAttributes = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();

        this.micPermissionLauncher = activity.registerForActivityResult(
            new ActivityResultContracts.RequestPermission(),
            granted -> {
                String accentToRun = pendingPermissionSttAccent != null ? pendingPermissionSttAccent : "en-GB";
                pendingPermissionSttAccent = null;
                if (Boolean.TRUE.equals(granted)) {
                    startRecognizerInternal(accentToRun);
                } else {
                    dispatchJsCallback("__linguakidsOnNativeSttError", "not-allowed");
                    dispatchJsCallback("__linguakidsOnNativeSttEnd", "");
                }
            }
        );

        this.sttIntentLauncher = activity.registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                    ArrayList<String> matches = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                    if (matches != null && !matches.isEmpty() && matches.get(0) != null && !matches.get(0).trim().isEmpty()) {
                        dispatchJsCallback("__linguakidsOnNativeSttResult", matches.get(0).trim());
                    } else {
                        dispatchJsCallback("__linguakidsOnNativeSttError", "no-speech");
                    }
                } else {
                    dispatchJsCallback("__linguakidsOnNativeSttError", "no-speech");
                }
                dispatchJsCallback("__linguakidsOnNativeSttEnd", "");
            }
        );

        initTts(null);
    }

    private void initTts(String enginePackage) {
        ttsReady = false;
        TextToSpeech.OnInitListener listener = status -> {
            if (status == TextToSpeech.SUCCESS && tts != null) {
                tts.setAudioAttributes(speechAudioAttributes);
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {}

                    @Override
                    public void onDone(String utteranceId) {
                        abandonAudioFocus();
                    }

                    @Override
                    public void onError(String utteranceId) {
                        abandonAudioFocus();
                    }

                    @Override
                    public void onStop(String utteranceId, boolean interrupted) {
                        if (!interrupted) {
                            abandonAudioFocus();
                        }
                    }
                });
                ttsReady = true;
                if (pendingSpeakText != null) {
                    String queuedText = pendingSpeakText;
                    String queuedAccent = pendingSpeakAccent;
                    double queuedRate = pendingSpeakRate;
                    pendingSpeakText = null;
                    speakOnMainThread(queuedText, queuedAccent, queuedRate);
                }
            } else if (!triedGoogleFallbackEngine) {
                triedGoogleFallbackEngine = true;
                if (tts != null) {
                    try {
                        tts.shutdown();
                    } catch (Exception ignored) {}
                    tts = null;
                }
                initTts("com.google.android.tts");
            }
        };

        try {
            Context appCtx = activity.getApplicationContext();
            if (enginePackage != null) {
                tts = new TextToSpeech(appCtx, listener, enginePackage);
            } else {
                tts = new TextToSpeech(appCtx, listener);
            }
        } catch (Exception ignored) {
            tts = null;
            ttsReady = false;
        }
    }

    private void applyBestLanguage(String accent) {
        if (tts == null) return;
        Locale preferred = Locale.forLanguageTag(accent != null && !accent.isEmpty() ? accent : "en-GB");
        Locale[] candidates = new Locale[] {
            preferred,
            Locale.UK,
            Locale.US,
            Locale.ENGLISH,
            Locale.getDefault()
        };
        for (Locale candidate : candidates) {
            if (candidate == null) continue;
            int availability = tts.isLanguageAvailable(candidate);
            if (availability >= TextToSpeech.LANG_AVAILABLE) {
                tts.setLanguage(candidate);
                return;
            }
        }
        tts.setLanguage(Locale.US);
    }

    private void requestAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (currentFocusRequest == null) {
                    currentFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                        .setAudioAttributes(speechAudioAttributes)
                        .build();
                }
                audioManager.requestAudioFocus(currentFocusRequest);
            } else {
                audioManager.requestAudioFocus(
                    null,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                );
            }
        } catch (Exception ignored) {}
    }

    private void abandonAudioFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (currentFocusRequest != null) {
                    audioManager.abandonAudioFocusRequest(currentFocusRequest);
                }
            } else {
                audioManager.abandonAudioFocus(null);
            }
        } catch (Exception ignored) {}
    }

    private void speakOnMainThread(String text, String accent, double rate) {
        if (text == null || text.trim().isEmpty()) return;
        if (tts == null) {
            pendingSpeakText = text;
            pendingSpeakAccent = accent != null ? accent : "en-GB";
            pendingSpeakRate = rate;
            triedGoogleFallbackEngine = false;
            initTts(null);
            return;
        }
        if (!ttsReady) {
            pendingSpeakText = text;
            pendingSpeakAccent = accent != null ? accent : "en-GB";
            pendingSpeakRate = rate;
            return;
        }

        try {
            applyBestLanguage(accent);
            float clampedRate = (float) Math.max(0.5, Math.min(1.8, rate));
            tts.setSpeechRate(clampedRate);
            tts.setPitch(1.05f);
            requestAudioFocus();

            Bundle params = new Bundle();
            params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
            params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);

            String utteranceId = UUID.randomUUID().toString();
            tts.speak(text.trim(), TextToSpeech.QUEUE_FLUSH, params, utteranceId);
        } catch (Exception ignored) {
            abandonAudioFocus();
        }
    }

    @JavascriptInterface
    public boolean isTtsAvailable() {
        return true;
    }

    @JavascriptInterface
    public boolean isSttAvailable() {
        return true;
    }

    @JavascriptInterface
    public void speak(String text, String accent, double rate) {
        mainHandler.post(() -> speakOnMainThread(text, accent, rate));
    }

    @JavascriptInterface
    public void stopSpeaking() {
        mainHandler.post(() -> {
            pendingSpeakText = null;
            if (tts != null) {
                try {
                    tts.stop();
                } catch (Exception ignored) {}
            }
            abandonAudioFocus();
        });
    }

    @JavascriptInterface
    public void playFallbackTone(String kind) {
        mainHandler.post(() -> {
            ToneGenerator toneGen = null;
            try {
                toneGen = new ToneGenerator(AudioManager.STREAM_MUSIC, 65);
                int tone = "success".equals(kind)
                    ? ToneGenerator.TONE_PROP_ACK
                    : ToneGenerator.TONE_PROP_BEEP;
                toneGen.startTone(tone, "success".equals(kind) ? 160 : 80);
                final ToneGenerator ref = toneGen;
                mainHandler.postDelayed(() -> {
                    try {
                        ref.release();
                    } catch (Exception ignored) {}
                }, 260);
            } catch (Exception ignored) {
                if (toneGen != null) {
                    try {
                        toneGen.release();
                    } catch (Exception ignoredRelease) {}
                }
            }
        });
    }

    @JavascriptInterface
    public void startListening(String accent) {
        mainHandler.post(() -> {
            String chosenAccent = (accent != null && !accent.trim().isEmpty()) ? accent.trim() : "en-GB";
            if (ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                pendingPermissionSttAccent = chosenAccent;
                micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO);
                return;
            }
            startRecognizerInternal(chosenAccent);
        });
    }

    @JavascriptInterface
    public void stopListening() {
        mainHandler.post(() -> {
            if (speechRecognizer != null) {
                try {
                    speechRecognizer.stopListening();
                } catch (Exception ignored) {}
            }
        });
    }

    private void startRecognizerInternal(String accent) {
        activeSttAccent = accent;
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, activeSttAccent);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, activeSttAccent);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);

        if (SpeechRecognizer.isRecognitionAvailable(activity)) {
            try {
                if (speechRecognizer != null) {
                    speechRecognizer.destroy();
                }
                speechRecognizer = SpeechRecognizer.createSpeechRecognizer(activity);
                speechRecognizer.setRecognitionListener(new RecognitionListener() {
                    @Override
                    public void onReadyForSpeech(Bundle params) {}

                    @Override
                    public void onBeginningOfSpeech() {}

                    @Override
                    public void onRmsChanged(float rmsdB) {}

                    @Override
                    public void onBufferReceived(byte[] buffer) {}

                    @Override
                    public void onEndOfSpeech() {}

                    @Override
                    public void onError(int error) {
                        String reason = error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS
                            ? "not-allowed"
                            : (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)
                                ? "no-speech"
                                : "speech_error";
                        dispatchJsCallback("__linguakidsOnNativeSttError", reason);
                        dispatchJsCallback("__linguakidsOnNativeSttEnd", "");
                    }

                    @Override
                    public void onResults(Bundle results) {
                        ArrayList<String> matches = results != null
                            ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        if (matches != null && !matches.isEmpty() && matches.get(0) != null && !matches.get(0).trim().isEmpty()) {
                            dispatchJsCallback("__linguakidsOnNativeSttResult", matches.get(0).trim());
                        } else {
                            dispatchJsCallback("__linguakidsOnNativeSttError", "no-speech");
                        }
                        dispatchJsCallback("__linguakidsOnNativeSttEnd", "");
                    }

                    @Override
                    public void onPartialResults(Bundle partialResults) {}

                    @Override
                    public void onEvent(int eventType, Bundle params) {}
                });
                speechRecognizer.startListening(intent);
                return;
            } catch (Exception ignored) {
                // Fall back to system speech activity below
            }
        }

        try {
            sttIntentLauncher.launch(intent);
        } catch (ActivityNotFoundException e) {
            dispatchJsCallback("__linguakidsOnNativeSttError", "speech_unavailable");
            dispatchJsCallback("__linguakidsOnNativeSttEnd", "");
        }
    }

    private void dispatchJsCallback(String fnName, String arg) {
        mainHandler.post(() -> {
            if (webView == null) return;
            String quoted = JSONObject.quote(arg != null ? arg : "");
            String script = "if (typeof window." + fnName + " === 'function') { window." + fnName + "(" + quoted + "); }";
            webView.evaluateJavascript(script, null);
        });
    }

    public void destroy() {
        mainHandler.post(() -> {
            pendingSpeakText = null;
            if (tts != null) {
                try {
                    tts.stop();
                    tts.shutdown();
                } catch (Exception ignored) {}
                tts = null;
                ttsReady = false;
            }
            if (speechRecognizer != null) {
                try {
                    speechRecognizer.destroy();
                } catch (Exception ignored) {}
                speechRecognizer = null;
            }
            abandonAudioFocus();
        });
    }
}
