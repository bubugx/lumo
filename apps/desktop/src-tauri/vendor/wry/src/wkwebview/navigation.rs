use objc2::DeclaredClass;
#[cfg(target_os = "macos")]
use objc2_foundation::{
  MainThreadMarker, NSError, NSURL, NSURLErrorCancelled, NSURLErrorDomain,
  NSURLErrorFailingURLErrorKey,
};
use objc2_foundation::{NSObjectProtocol, NSString};
use objc2_web_kit::{
  WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationResponse,
  WKNavigationResponsePolicy,
};

#[cfg(target_os = "ios")]
use crate::wkwebview::ios::WKWebView::WKWebView;
#[cfg(target_os = "macos")]
use objc2_web_kit::WKWebView;

use crate::PageLoadEvent;

use super::class::wry_navigation_delegate::WryNavigationDelegate;
use super::nsstring_utf8;

/// Observes failed main-frame navigations on an existing macOS Wry webview.
///
/// The handler receives the failed URL when WebKit provides one, and the native
/// error code. Returns `false` if the Wry delegate is unavailable.
///
/// # Safety
///
/// `webview` must be a live `WKWebView` pointer used only on the main thread.
#[cfg(target_os = "macos")]
pub unsafe fn set_navigation_failure_handler(
  webview: *mut std::ffi::c_void,
  handler: impl Fn(Option<String>, isize) + 'static,
) -> bool {
  if MainThreadMarker::new().is_none() {
    return false;
  }
  let Some(webview) = (unsafe { webview.cast::<WKWebView>().as_ref() }) else {
    return false;
  };
  let Some(delegate) = (unsafe { webview.navigationDelegate() }) else {
    return false;
  };
  let delegate: &objc2::runtime::AnyObject = (*delegate).as_ref();
  let Some(delegate) = delegate.downcast_ref::<WryNavigationDelegate>() else {
    return false;
  };

  let handler = std::rc::Rc::new(handler);
  let pending = {
    let mut state = delegate.ivars().navigation_failure.borrow_mut();
    state.handler = Some(handler.clone());
    state.pending.take()
  };
  // The native view can begin loading before Tauri finishes exposing its handle.
  if let Some((url, code)) = pending {
    handler(url, code);
  }
  true
}

#[cfg(target_os = "macos")]
pub(crate) fn did_start_provisional_navigation(
  this: &WryNavigationDelegate,
  navigation: Option<&WKNavigation>,
) {
  use objc2::Message;

  if let Some(navigation) = navigation {
    record_navigation(this, Some(navigation.retain()));
  }
}

#[cfg(target_os = "macos")]
pub(crate) fn record_navigation(
  this: &WryNavigationDelegate,
  navigation: Option<objc2::rc::Retained<WKNavigation>>,
) {
  if let Some(navigation) = navigation {
    let mut state = this.ivars().navigation_failure.borrow_mut();
    state.navigation = Some(navigation);
    state.pending = None;
  }
}

#[cfg(target_os = "macos")]
fn is_current_navigation(this: &WryNavigationDelegate, navigation: Option<&WKNavigation>) -> bool {
  let state = this.ivars().navigation_failure.borrow();
  state
    .navigation
    .as_deref()
    .zip(navigation)
    .is_none_or(|(current, event)| std::ptr::eq(current, event))
}

#[cfg(target_os = "macos")]
pub(crate) fn did_fail_navigation(
  this: &WryNavigationDelegate,
  navigation: Option<&WKNavigation>,
  error: &NSError,
) {
  let code = error.code();
  if (code == NSURLErrorCancelled && &*error.domain() == unsafe { NSURLErrorDomain })
    || !is_current_navigation(this, navigation)
  {
    return;
  }
  let info = error.userInfo();
  let failed_url = info
    .objectForKey(unsafe { NSURLErrorFailingURLErrorKey })
    .and_then(|url| url.downcast::<NSURL>().ok())
    .and_then(|url| url.absoluteString())
    .or_else(|| {
      // Some WebKit errors include only the older string key.
      #[allow(deprecated)]
      let key = unsafe { objc2_foundation::NSURLErrorFailingURLStringErrorKey };
      info
        .objectForKey(key)
        .and_then(|url| url.downcast::<NSString>().ok())
    })
    .and_then(|url| nsstring_utf8(&url));

  let handler = {
    let mut state = this.ivars().navigation_failure.borrow_mut();
    let Some(handler) = state.handler.clone() else {
      state.pending = Some((failed_url, code));
      return;
    };
    handler
  };
  handler(failed_url, code);
}

pub(crate) fn did_commit_navigation(
  this: &WryNavigationDelegate,
  webview: &WKWebView,
  _navigation: Option<&WKNavigation>,
) {
  #[cfg(target_os = "macos")]
  if !is_current_navigation(this, _navigation) {
    return;
  }

  unsafe {
    // Call on_load_handler
    if let Some(on_page_load) = &this.ivars().on_page_load_handler {
      on_page_load(PageLoadEvent::Started);
    }

    // Inject scripts
    let mut pending_scripts = this.ivars().pending_scripts.lock().unwrap();
    if let Some(scripts) = &*pending_scripts {
      for script in scripts {
        #[cfg(feature = "tracing")]
        let handler = block2::RcBlock::new(
          |_val: *mut objc2::runtime::AnyObject, err: *mut objc2_foundation::NSError| {
            if !err.is_null() {
              let description = (*err).localizedDescription().to_string();
              tracing::debug!("Exception during script eval: {description}");
            }
          },
        );
        #[cfg(feature = "tracing")]
        let handler = Some(&*handler);
        #[cfg(not(feature = "tracing"))]
        let handler = None;

        webview.evaluateJavaScript_completionHandler(&NSString::from_str(script), handler);
      }
      *pending_scripts = None;
    }
  }
}

pub(crate) fn did_finish_navigation(
  this: &WryNavigationDelegate,
  _navigation: Option<&WKNavigation>,
) {
  #[cfg(target_os = "macos")]
  if !is_current_navigation(this, _navigation) {
    return;
  }

  if let Some(on_page_load) = &this.ivars().on_page_load_handler {
    on_page_load(PageLoadEvent::Finished);
  }
}

// Navigation handler
pub(crate) fn navigation_policy(
  this: &WryNavigationDelegate,
  _webview: &WKWebView,
  action: &WKNavigationAction,
  handler: &block2::Block<dyn Fn(WKNavigationActionPolicy)>,
) {
  unsafe {
    // <https://developer.apple.com/documentation/webkit/wknavigationaction/shouldperformdownload>
    // Available: macOS 11.3+, iOS 14.5+
    let can_download = action.respondsToSelector(objc2::sel!(shouldPerformDownload));
    let should_download: bool = if can_download {
      action.shouldPerformDownload()
    } else {
      false
    };
    if should_download {
      let has_download_handler = this.ivars().has_download_handler;
      if has_download_handler {
        (*handler).call((WKNavigationActionPolicy::Download,));
      } else {
        (*handler).call((WKNavigationActionPolicy::Cancel,));
      }
    } else {
      let Some(url) = action
        .request()
        .URL()
        .and_then(|url| url.absoluteString())
        .and_then(|url| nsstring_utf8(&url))
      else {
        (*handler).call((WKNavigationActionPolicy::Cancel,));
        return;
      };
      let function = &this.ivars().navigation_policy_function;
      match function(url) {
        true => (*handler).call((WKNavigationActionPolicy::Allow,)),
        false => (*handler).call((WKNavigationActionPolicy::Cancel,)),
      };
    }
  }
}

// Navigation handler
pub(crate) fn navigation_policy_response(
  this: &WryNavigationDelegate,
  _webview: &WKWebView,
  response: &WKNavigationResponse,
  handler: &block2::Block<dyn Fn(WKNavigationResponsePolicy)>,
) {
  unsafe {
    let can_show_mime_type = response.canShowMIMEType();

    if !can_show_mime_type {
      let has_download_handler = this.ivars().has_download_handler;
      if has_download_handler {
        (*handler).call((WKNavigationResponsePolicy::Download,));
        return;
      }
    }

    (*handler).call((WKNavigationResponsePolicy::Allow,));
  }
}

pub(crate) fn web_content_process_did_terminate(
  this: &WryNavigationDelegate,
  _webview: &WKWebView,
) {
  if let Some(on_web_content_process_terminate) =
    &this.ivars().on_web_content_process_terminate_handler
  {
    on_web_content_process_terminate();
  }
}
