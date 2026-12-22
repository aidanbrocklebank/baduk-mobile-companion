package io.github.aidanbrocklebank.badukmobilecompanion;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Moves camera photos into the phone's gallery.
 *
 * When the page's camera input is used, Capacitor's BridgeWebChromeClient has the camera app
 * write the photo to a temp file in the app's external Pictures folder, and never deletes it.
 * The JS side calls moveToGallery() once it has decoded the photo, and every file there is
 * copied into MediaStore (Pictures/Go Mobile Companion) and then deleted.
 */
@CapacitorPlugin(name = "CameraCaptures")
public class CameraCapturesPlugin extends Plugin {
    private static final String ALBUM = Environment.DIRECTORY_PICTURES + "/Go Mobile Companion";

    @PluginMethod
    public void moveToGallery(PluginCall call) {
        // Scoped MediaStore writes need no permission from Android 10 (API 29). Older devices
        // keep the files where they are.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.resolve(result(0));
            return;
        }
        File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES);
        File[] files = dir == null ? null : dir.listFiles((d, name) -> name.toLowerCase().endsWith(".jpg"));
        int moved = 0;
        if (files != null) {
            for (File f : files) {
                // An empty file is a capture that was cancelled; just drop it. A failed copy
                // keeps its file so the next call retries.
                boolean empty = f.length() == 0;
                if (!empty && !copyToGallery(f)) continue;
                if (!empty) moved++;
                if (!f.delete()) Logger.warn("CameraCaptures", "couldn't delete " + f.getName());
            }
        }
        call.resolve(result(moved));
    }

    private static JSObject result(int moved) {
        JSObject r = new JSObject();
        r.put("moved", moved);
        return r;
    }

    private boolean copyToGallery(File f) {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, galleryName(f));
        values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
        values.put(MediaStore.Images.Media.RELATIVE_PATH, ALBUM);
        values.put(MediaStore.Images.Media.DATE_TAKEN, f.lastModified());
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        Uri uri = resolver.insert(collection, values);
        if (uri == null) return false;
        try (InputStream in = new FileInputStream(f); OutputStream out = resolver.openOutputStream(uri)) {
            if (out == null) throw new java.io.IOException("no output stream");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } catch (Exception e) {
            Logger.error("CameraCaptures", "couldn't copy " + f.getName(), e);
            resolver.delete(uri, null, null);
            return false;
        }
        values.clear();
        values.put(MediaStore.Images.Media.IS_PENDING, 0);
        resolver.update(uri, values, null, null);
        return true;
    }

    /** "JPEG_20261115_232200_123456.jpg" (Capacitor's temp name) -> "IMG_20261115_232200.jpg". */
    private static String galleryName(File f) {
        String[] parts = f.getName().split("_");
        if (parts.length >= 3 && parts[0].equals("JPEG")) return "IMG_" + parts[1] + "_" + parts[2] + ".jpg";
        return f.getName();
    }
}
