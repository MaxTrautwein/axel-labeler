import numpy as np
import pytest
from pypcd4 import PointCloud

from axel_labler.pcd import load_frame_points, load_points, parse_points


def test_points_are_turned_into_the_label_frame(tmp_path):
    # PCD axes: x along the vehicle (front +), y across (sensor side at the smaller y), z up
    path = tmp_path / "veh-0001.pcd"
    pcd = np.array([[1.0, 2.0, 3.0, 40.0], [np.nan, 0.0, 0.0, 1.0]], dtype=np.float32)
    PointCloud.from_points(pcd, ("x", "y", "z", "reflectivity"), (np.float32,) * 4).save(str(path))
    assert load_points(path).tolist() == [[-2.0, 1.0, 3.0, 40.0]]
    assert parse_points(path.read_bytes()).tolist() == [[-2.0, 1.0, 3.0, 40.0]]


def test_frame_index_is_loaded_with_the_points(tmp_path):
    path = tmp_path / "selected_frames.pcd"
    xyzr = [np.array([1.0, np.nan, 5.0], dtype=np.float32)] + [np.ones(3, np.float32)] * 3
    frames = np.array([1001, 1002, 4_000_000_000], dtype=np.uint32)
    fields = ("x", "y", "z", "reflectivity", "frame_index")
    PointCloud.from_points(xyzr + [frames], fields, (np.float32,) * 4 + (np.uint32,)).save(
        str(path)
    )
    points, index = load_frame_points(path)
    assert len(points) == 2  # the NaN row is dropped, with its frame index
    assert index.tolist() == [1001, 4_000_000_000]
    assert load_points(path).tolist() == points.tolist()


def test_frame_index_required(tmp_path):
    path = tmp_path / "veh-0001.pcd"
    pcd = np.ones((2, 4), dtype=np.float32)
    PointCloud.from_points(pcd, ("x", "y", "z", "reflectivity"), (np.float32,) * 4).save(str(path))
    with pytest.raises(ValueError, match="frame_index"):
        load_frame_points(path)
