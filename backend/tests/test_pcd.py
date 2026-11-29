import numpy as np
from pypcd4 import PointCloud

from axel_labler.pcd import load_points


def test_points_are_turned_into_the_label_frame(tmp_path):
    # PCD axes: x along the vehicle (front +), y across (sensor side at the smaller y), z up
    path = tmp_path / "veh-0001.pcd"
    pcd = np.array([[1.0, 2.0, 3.0, 40.0], [np.nan, 0.0, 0.0, 1.0]], dtype=np.float32)
    PointCloud.from_points(pcd, ("x", "y", "z", "reflectivity"), (np.float32,) * 4).save(str(path))
    assert load_points(path).tolist() == [[-2.0, 1.0, 3.0, 40.0]]
