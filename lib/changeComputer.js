var objectDiff = require('deep-diff'),
    _ = require('lodash'),
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES;

var CHANGE_TYPES = {
    ARRAY: 'A',
    NEW: 'N',
    EDIT: 'E',
    DELETE: 'D'
}

/**
 * Collects the value attributes according to the passed in deltas.
 * Each delta contains a path.  The values attributes are walked according to the
 * path segments.  This is basically a poor mans xpath :-).  We are not dealing with
 * a document, so it must be a manual process
 * @param deltas
 * @private
 */
function computeChange(left, right) {
    var deltas = objectDiff(left.toJson(), right.toJson());
    var diffValues = [];
    _.forEach(deltas, function (delta) {
        var changedValue = null;
        //var v = getValueObject(delta.path, self.values);
        var kind = delta.kind;
        if (kind === CHANGE_TYPES.ARRAY) {
            var idx = delta.index;

            var itemModOp = delta.item.kind;
            // For a delete, we must look up the values in the old record.  They will not exist in
            // the new record.  The values must be null'd
            if (itemModOp === CHANGE_TYPES.DELETE) {
                var oldValue = getValueObjectByPath(delta.path, left.values);
                if (oldValue && _.isArray(oldValue.value)) {
                    var oldArray = oldValue.value;
                    // We must null out the values
                    changedValue = _.cloneDeep(oldArray[idx]);
                    _.forEach(changedValue, function (valueObject) {
                        valueObject.value = null;
                    });
                }
            } else {
                console.log('Change here');
                // This is an add, return just the element that was actually added
                changedValue = getValueObjectByPath(delta.path, right.values);
                if (changedValue && _.isArray(changedValue.value)) {
                    changedValue = changedValue.value[idx]
                }
            }

        }else {
            // The following are for individual object/attribute changes
            if (kind === CHANGE_TYPES.DELETE) {
                var oldValue = getValueObjectByPath(delta.path, left.values);
                if (oldValue) {
                    changedValue = _.cloneDeep(oldValue);
                    if (_.isArray(changedValue.value)) {
                        _.forEach(changedValue.value, function (item) {
                            if (_.isArray(item)) {
                                _.forEach(item, function (sub) {
                                    sub.value = null;
                                });
                            } else {
                                item.value = null;
                            }
                        });
                    } else {
                        changedValue.value = null;
                    }

                }
            }else{
                // Just return the individual value object for that changed attribute
                changedValue = getValueObjectByPath(delta.path, right.values);
            }
        }
        if (changedValue) {
            diffValues.push(changedValue);
        }
    });

    return diffValues;
}

/**
 * Walks the values graph for the given path
 * @param path
 * @param values
 * @returns {*}
 */
function getValueObjectByPath(path, values) {
    var currentValue = values;
    _.forEach(path, function (segment) {
        // If this is a mapped array, the array element at the index
        // should be an array of values, like the root values
        if (typeof segment === 'number' &&
            _.isObject(currentValue) &&
            currentValue.type === FIELD_TYPES.MAPPED_ARRAY_ELEMENTS) {
            var selectValue = currentValue.value;
            if (_.isArray(selectValue) &&
                selectValue.length > segment) {
                currentValue = selectValue[segment];
                return true;
            }
            currentValue = null;
            return false;

        } else {
            var found = null;
            var selectFromValue = null;
            if (_.isArray(currentValue)) {
                selectFromValue = currentValue;

            } else if (_.isObject(currentValue) &&
                _.isArray(currentValue.value)) {
                selectFromValue = currentValue.value;
            }
            if (selectFromValue) {
                found = selectFromValue.find(function (item) {
                    return item.fieldPath === segment;
                });
            }
            currentValue = found;
            return currentValue;
        }
    });
    return currentValue;
};

module.exports = {
    computeChange: computeChange
}