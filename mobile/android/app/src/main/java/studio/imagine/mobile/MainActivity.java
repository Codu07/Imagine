package studio.imagine.mobile;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
public class MainActivity extends BridgeActivity {
 @Override public void onCreate(Bundle state) { registerPlugin(ImagineNativePlugin.class); super.onCreate(state); }
}
