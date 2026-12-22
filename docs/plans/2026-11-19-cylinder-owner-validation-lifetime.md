# Cylinder owner tolerance after a mesh job is exposed

To check parameter consistency, the validator reads the current 3D curve, its trimmed interval and the located face’s stored pcurve. It measures the approximation error over the shared parameter range in working units. Within a serial STEP transfer, the validated cylinder face retains that result for its original support and oriented wire. Outside that lifetime a mesh job can change the support, interval, wire traversal or pcurve poles. Each such validation reads the current representations.
