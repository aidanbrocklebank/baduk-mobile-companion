package io.github.aidanbrocklebank.badukmobilecompanion;

import android.speech.tts.TextToSpeech;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Locale;

/**
 * Speaks short phrases with the phone's text-to-speech engine, for the Go clock's byo-yomi
 * announcements. The WebView has no speechSynthesis, so this stands in for it. The engine is
 * started when the plugin loads; a phrase asked for before it's ready is dropped.
 */
@CapacitorPlugin(name = "Speech")
public class SpeechPlugin extends Plugin {
    private TextToSpeech tts;
    private boolean ready = false;

    @Override
    public void load() {
        tts = new TextToSpeech(getContext(), status -> ready = status == TextToSpeech.SUCCESS);
    }

    /**
     * Says `text` in the language `lang` (a BCP 47 tag). Rejects if the engine isn't ready or
     * has no voice for that language, so the caller can fall back to another.
     */
    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        Locale locale = Locale.forLanguageTag(call.getString("lang", "en"));
        if (!ready) {
            call.reject("text-to-speech isn't ready");
            return;
        }
        int lang = tts.setLanguage(locale);
        if (lang == TextToSpeech.LANG_MISSING_DATA || lang == TextToSpeech.LANG_NOT_SUPPORTED) {
            call.reject("no voice for " + locale);
            return;
        }
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "clock");
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (tts != null) tts.shutdown();
    }
}
