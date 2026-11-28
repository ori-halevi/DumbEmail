package com.dumbemail.app;

import android.content.Context;
import android.graphics.Rect;
import android.util.AttributeSet;
import android.util.Log;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;

import com.getcapacitor.CapacitorWebView;

/**
 * The WebView, with the system's text-selection menu extended.
 *
 * <p>WHY THIS CLASS EXISTS. Selecting text raises Android's own floating
 * toolbar — cut, copy, paste, share. It is drawn by the platform, outside the
 * page, and the web layer has no API that can add an item to it, hide it, or
 * even know it is there. So when the app drew its own formatting bar next to a
 * selection, the result was two toolbars around the same words. Telegram has
 * one: the system's, with its own items inside it, overflowing into the ⋮ that
 * the toolbar already provides when the row runs out of room. That shape is
 * only reachable from here.
 *
 * <p>HOW. A view is asked to start an action mode through
 * {@link View#startActionMode}, and whoever overrides that call gets to see —
 * and wrap — the callback that builds the menu. Capacitor creates the WebView
 * from a layout file, so the way in is to override that layout with one naming
 * this subclass; {@code Bridge} finds the view by id and only requires that it
 * be a {@link CapacitorWebView}, which this still is.
 *
 * <p>The wrapper adds items and delegates EVERYTHING else to the callback the
 * platform passed in. That callback is what makes copy and paste work; a
 * wrapper that answered for itself instead would quietly take them away.
 */
public class FormatWebView extends CapacitorWebView {

    private static final String TAG = "DumbEmailNode";

    /**
     * The marks, as menu items: id, label, and the command the page runs.
     *
     * <p>Seven, and the seven are the point — this is Telegram's set minus the
     * two email cannot honestly carry (a spoiler, and a quote, whose tag is
     * already how mail marks reply history). Anything beyond them is a letter,
     * not a chat message, and lives in the letter composer instead.
     */
    private static final int[][] ITEMS = {
        { 0x7F0DE001, R.string.format_bold },
        { 0x7F0DE002, R.string.format_italic },
        { 0x7F0DE003, R.string.format_underline },
        { 0x7F0DE004, R.string.format_strike },
        { 0x7F0DE005, R.string.format_mono },
        { 0x7F0DE006, R.string.format_link },
        { 0x7F0DE007, R.string.format_plain },
    };

    /** The command each item sends to the page, in the same order as ITEMS. */
    private static final String[] COMMANDS = {
        "bold", "italic", "underline", "strikeThrough", "mono", "link", "clear",
    };

    /**
     * Where our items sit in the menu.
     *
     * <p>HIGH on purpose, which is a decision and not a default. The floating
     * toolbar fits about three items in its row and drops the rest into the ⋮
     * overflow, in menu order — so a low order would put ours on screen at the
     * cost of one of the platform's, and WHICH one is lost depends on the
     * device, the font size and what is in the clipboard. Measured here: at
     * order 1 the item took a seat and "Select all" fell into the overflow;
     * on the author's own touch it displaced "Copy". Taking the clipboard
     * action a person has used for years, unpredictably, to save one tap, is
     * the wrong trade. Seven items were never going to fit a three-item row
     * anyway; this way they are all together, in the same place, on every
     * device.
     */
    private static final int ORDER = 200;

    public FormatWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
        // Says, at runtime, that the layout override actually took: that the
        // view Capacitor inflated is this one and not the library's. Nothing
        // else in the app can report that, and a layout file sitting in the APK
        // would look identical if it were being ignored.
        Log.i(TAG, "FormatWebView in use — selection menu is extended");
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback) {
        return super.startActionMode(new Wrapper(callback));
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        // TYPE_FLOATING is the one that matters (the bubble beside the
        // selection); TYPE_PRIMARY is the older bar docked under the status
        // bar. Both are wrapped, because which one a device uses is the
        // device's business.
        return super.startActionMode(new Wrapper(callback), type);
    }

    /**
     * Run one mark against the page's live selection.
     *
     * <p>The action mode is deliberately left OPEN. The selection is still
     * there while it is, so the next mark is another two taps and not a fresh
     * long-press — and closing it would take the selection with it, which was
     * measured: immediately after {@code finish()} the page reports an empty,
     * collapsed selection and an editor that has lost focus.
     */
    private void format(String command) {
        evaluateJavascript(
            "window.__deFormat && window.__deFormat(\"" + command + "\")",
            value -> Log.i(TAG, "format " + command + " -> " + value)
        );
    }

    /**
     * Adds our items to whatever menu the platform built, and passes every
     * other question through to the original callback.
     *
     * <p>Extends {@link ActionMode.Callback2} rather than implementing
     * {@link ActionMode.Callback}: the floating toolbar asks the callback where
     * the selected text IS, through {@code onGetContentRect}, and positions
     * itself from the answer. A wrapper that dropped that question would leave
     * the toolbar in the corner of the screen.
     */
    private final class Wrapper extends ActionMode.Callback2 {

        private final ActionMode.Callback inner;
        /** Set the moment the platform tears this mode down. */
        private boolean destroyed;
        /** The pending re-show, so it can be withdrawn with the mode. */
        private Runnable pendingInvalidate;

        Wrapper(ActionMode.Callback inner) {
            this.inner = inner;
        }

        private void addItems(Menu menu) {
            if (menu.findItem(ITEMS[0][0]) != null) return; // onPrepare runs repeatedly
            // AppLocale, not the bare context: these are read in the APP's
            // language, which is not always the phone's — the same rule every
            // other string Android draws for us follows.
            Context ctx = AppLocale.wrap(getContext());
            for (int i = 0; i < ITEMS.length; i++) {
                menu.add(Menu.NONE, ITEMS[i][0], ORDER + i, ctx.getString(ITEMS[i][1]))
                    .setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM);
            }
        }

        @Override
        public boolean onCreateActionMode(ActionMode mode, Menu menu) {
            boolean keep = inner.onCreateActionMode(mode, menu);
            if (keep) addItems(menu);
            return keep;
        }

        @Override
        public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
            boolean changed = inner.onPrepareActionMode(mode, menu);
            addItems(menu);
            // true, not `changed`: we just touched the menu even when the
            // original callback reports it did not.
            return true;
        }

        @Override
        public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
            for (int i = 0; i < ITEMS.length; i++) {
                if (item.getItemId() == ITEMS[i][0]) {
                    format(COMMANDS[i]);
                    // Put the toolbar back. Picking an item out of the ⋮
                    // overflow dismisses the toolbar even though the selection
                    // survives untouched — which would make the SECOND mark on
                    // the same words cost a fresh long-press, and marking a
                    // phrase bold and mono is an ordinary thing to want.
                    // invalidate() re-runs onPrepareActionMode and the toolbar
                    // comes back around the same selection (measured on the
                    // device). The delay lets the command's own DOM change
                    // settle first; invalidating into the middle of it brings
                    // the toolbar back and then loses it again.
                    //
                    // Withdrawn if the mode dies inside those 150ms — the
                    // selection being tapped away, or the link command raising
                    // a dialog that takes window focus. A floating toolbar
                    // checks that it is still initialized when invalidated and
                    // throws if it is not, and an exception on the UI thread
                    // is the app going down.
                    if (pendingInvalidate != null) removeCallbacks(pendingInvalidate);
                    pendingInvalidate = () -> {
                        pendingInvalidate = null;
                        if (destroyed) return;
                        try {
                            mode.invalidate();
                        } catch (Exception e) {
                            // The mode went away between the check and the call.
                            Log.i(TAG, "selection toolbar gone before refresh");
                        }
                    };
                    postDelayed(pendingInvalidate, 150);
                    return true;
                }
            }
            return inner.onActionItemClicked(mode, item);
        }

        @Override
        public void onDestroyActionMode(ActionMode mode) {
            destroyed = true;
            if (pendingInvalidate != null) {
                removeCallbacks(pendingInvalidate);
                pendingInvalidate = null;
            }
            inner.onDestroyActionMode(mode);
        }

        @Override
        public void onGetContentRect(ActionMode mode, View view, Rect outRect) {
            if (inner instanceof ActionMode.Callback2) {
                ((ActionMode.Callback2) inner).onGetContentRect(mode, view, outRect);
            } else {
                super.onGetContentRect(mode, view, outRect);
            }
        }
    }
}
